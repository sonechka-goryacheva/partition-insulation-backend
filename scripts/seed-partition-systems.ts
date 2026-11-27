import { DataSource } from 'typeorm';
import { PartitionUserEntity } from '../src/entities/partition-user.entity';
import { PartitionSystemEntity } from '../src/entities/partition-system.entity';
import { PartitionLikeEntity } from '../src/entities/partition-like.entity';
import { PartitionAttributeEntity } from '../src/entities/partition-attribute.entity';
import { PartitionAttributeValueEntity } from '../src/entities/partition-attribute-value.entity';

// Сколько опубликованных конструкций добавить для плана запроса и пагинации
const SEED_COUNT = 100_000;
const SEED_NAME_PREFIX = 'Сид перегородка ';

const dataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  entities: [
    PartitionUserEntity,
    PartitionSystemEntity,
    PartitionLikeEntity,
    PartitionAttributeEntity,
    PartitionAttributeValueEntity,
  ],
  synchronize: false,
});

async function run() {
  await dataSource.initialize();

  const creators = await dataSource.query(
    `SELECT partition_user_id FROM partition_user WHERE partition_user_id = 1`,
  );
  if (creators.length === 0) {
    throw new Error('Нет пользователя engineer (id=1). Сначала выполните npm run migrate.');
  }

  // Повторный запуск заменяет предыдущую пачку, не трогая остальные конструкции.
  // Каждый запрос отдельно: драйвер не принимает несколько команд в одном prepared statement.
  const seededName = `${SEED_NAME_PREFIX}%`;
  await dataSource.query(
    `DELETE FROM partition_like
     WHERE partition_system_id IN (
       SELECT partition_system_id FROM partition_system WHERE partition_name LIKE $1
     )`,
    [seededName],
  );
  await dataSource.query(
    `DELETE FROM partition_attribute_value
     WHERE partition_system_id IN (
       SELECT partition_system_id FROM partition_system WHERE partition_name LIKE $1
     )`,
    [seededName],
  );
  await dataSource.query(`DELETE FROM partition_system WHERE partition_name LIKE $1`, [seededName]);

  // Rw 30–70 дБ и толщина 75–200 мм, чтобы фильтр каталога и индекс были осмысленными
  await dataSource.query(
    `
    INSERT INTO partition_system (
      partition_name,
      partition_description,
      partition_acoustic_summary,
      partition_status,
      partition_photo_key,
      partition_video_key,
      partition_thickness_mm,
      sound_index_rw,
      partition_yaw_deg,
      partition_pitch_deg,
      partition_created_at,
      partition_formed_at,
      partition_creator_id
    )
    SELECT
      $1 || n,
      'Каркасная перегородка из гипсокартона, индекс изоляции воздушного шума Rw '
        || (30 + (n % 41)) || ' дБ, толщина ' || (75 + (n % 5) * 25) || ' мм.',
      'Gypsum board partition on a metal stud, Rw '
        || (30 + (n % 41)) || ' dB, thickness ' || (75 + (n % 5) * 25) || ' mm.',
      'published',
      'partition-photo-default.svg',
      'partition-video-default.mp4',
      75 + (n % 5) * 25,
      30 + (n % 41),
      (n * 17) % 360,
      ((n * 3) % 91) - 45,
      NOW() - (n || ' minutes')::interval,
      NOW() - (n || ' minutes')::interval,
      1
    FROM generate_series(1, $2::int) AS n;
    `,
    [SEED_NAME_PREFIX, SEED_COUNT],
  );

  await dataSource.query(`
    SELECT setval(
      pg_get_serial_sequence('partition_system', 'partition_system_id'),
      (SELECT MAX(partition_system_id) FROM partition_system)
    );
  `);

  const [{ count }] = await dataSource.query(
    `SELECT COUNT(*)::int AS count FROM partition_system WHERE partition_name LIKE $1`,
    [`${SEED_NAME_PREFIX}%`],
  );
  console.log(`В partition_system добавлено конструкций: ${count}.`);

  await dataSource.destroy();
  process.exit(0);
}

run().catch(async (err) => {
  console.error('Ошибка наполнения:', err);
  if (dataSource.isInitialized) await dataSource.destroy();
  process.exit(1);
});
