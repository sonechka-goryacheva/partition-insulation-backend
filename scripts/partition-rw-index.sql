-- План запроса каталога до индекса по Rw и после него.
-- Берётся фильтр списка: опубликованные конструкции с индексом изоляции Rw = 52 дБ.
-- Страница с ORDER BY partition_system_id LIMIT 10 читается по первичному ключу,
-- поэтому для снимка плана ограничение страницы не ставится: иначе индекс по Rw не виден.
-- Перед запуском: npm run seed:partitions (100000 строк).
-- Команды выполнять по одной и сохранять план до индекса и план после него.

-- 1. Снять индекс, если он уже есть, и обновить статистику
DROP INDEX IF EXISTS idx_partition_sound_rw;
ANALYZE partition_system;

-- 2. План без индекса: Seq Scan
EXPLAIN ANALYZE
SELECT partition_system_id, partition_name, sound_index_rw
FROM partition_system
WHERE partition_status = 'published'
  AND sound_index_rw = 52;

-- 3. Индекс по полю, которым фильтрует каталог
CREATE INDEX idx_partition_sound_rw ON partition_system (sound_index_rw);
ANALYZE partition_system;

-- 4. План с индексом: Bitmap Index Scan on idx_partition_sound_rw
EXPLAIN ANALYZE
SELECT partition_system_id, partition_name, sound_index_rw
FROM partition_system
WHERE partition_status = 'published'
  AND sound_index_rw = 52;

-- Снятие индекса и повторный план без него
DROP INDEX idx_partition_sound_rw;
EXPLAIN ANALYZE
SELECT partition_system_id, partition_name, sound_index_rw
FROM partition_system
WHERE partition_status = 'published'
  AND sound_index_rw = 52;

-- Вернуть индекс: им пользуется фильтр каталога по Rw
CREATE INDEX idx_partition_sound_rw ON partition_system (sound_index_rw);
ANALYZE partition_system;
