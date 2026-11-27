import { ApiProperty } from '@nestjs/swagger';
import { PartitionSystemResponseDto } from './partition-system-response.dto';

// Страница списка: GET /api/partitions?page=1&limit=10
export class PartitionSystemPageDto {
  @ApiProperty({ example: 100000, description: 'Сколько конструкций подходит под фильтр' })
  total: number;

  @ApiProperty({ example: 1, description: 'Номер страницы, с 1' })
  page: number;

  @ApiProperty({ example: 10, description: 'Сколько конструкций на странице' })
  limit: number;

  @ApiProperty({ type: [PartitionSystemResponseDto], description: 'Конструкции этой страницы' })
  data: PartitionSystemResponseDto[];
}
