import { NestFactory, Reflector } from '@nestjs/core';
import { ClassSerializerInterceptor, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { networkInterfaces } from 'os';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { PartitionHttpExceptionFilter } from './common/partition-http-exception.filter';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');

  // Гостевое приложение Tauri ходит на API напрямую, без прокси Vite.
  // origin: true возвращает Origin запроса, сессионная кука сайта через прокси не затрагивается.
  app.enableCors({
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept', 'Origin'],
  });

  // Разбор куки: id сессии читается из req.cookies
  app.use(cookieParser());

  // Валидация DTO: лишние и системные поля с клиента отклоняются (400)
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      disableErrorMessages: true,
    }),
  );

  // Автоматически скрывает поля с @Exclude() (статус конструкции, пароль)
  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  // Ошибки: только HTTP-код, тело пустое
  app.useGlobalFilters(new PartitionHttpExceptionFilter());

  // Swagger: описание API; методы создателя помечены замком (кука partitionSessionId)
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Partition Insulation API')
    .setDescription('Расчёт звукоизоляции перегородок: конструкции, лента, лайки, пользователи')
    .setVersion('1.0')
    .addCookieAuth('partitionSessionId')
    .build();
  // operationId = имя метода контроллера (getPartitionSystems, likePartitionSystem, ...):
  // по нему кодогенерация фронтенда (swagger-typescript-api) называет методы api.partitions.*
  const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig, {
    operationIdFactory: (_controllerKey: string, methodKey: string) => methodKey,
  });
  SwaggerModule.setup('api', app, swaggerDocument);

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  const lanHosts = Object.values(networkInterfaces())
    .flat()
    .flatMap((item) => (item && item.family === 'IPv4' && !item.internal ? [item.address] : []));
  console.log(`Application is running on: http://localhost:${port}/api`);
  console.log(`LAN: ${lanHosts.map((host) => `http://${host}:${port}/api`).join(', ')}`);
  console.log(`Swagger: http://localhost:${port}/api`);
}
bootstrap();
