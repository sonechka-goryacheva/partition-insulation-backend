import { IsInt, IsString, Max, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

// Результат асинхронного сервиса: новые углы модели.
// Ключ сверяется в сервисе простым сравнением, в базу сервис сам не пишет.
export class ApplyPartitionOrientationDto {
  @ApiProperty({ example: 'soundrw8', description: 'Ключ асинхронного сервиса' })
  @IsString()
  partitionAsyncToken: string;

  @ApiProperty({ example: 92, minimum: 0, maximum: 359, description: 'Новый поворот вокруг вертикали, градусы' })
  @IsInt()
  @Min(0)
  @Max(359)
  partitionYawDeg: number;

  @ApiProperty({ example: 6, minimum: -45, maximum: 45, description: 'Новый наклон, градусы' })
  @IsInt()
  @Min(-45)
  @Max(45)
  partitionPitchDeg: number;
}
