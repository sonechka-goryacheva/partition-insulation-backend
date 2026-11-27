import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'crypto';
import { QueryFailedError } from 'typeorm';
import type { PartitionCurrentUser } from '../../../common/current-user';
import { PartitionSystemEntity } from '../../../entities/partition-system.entity';
import { TypeORMPartitionSystemsRepository } from '../repositories/typeorm-partition-systems.repository';
import { TypeORMPartitionLikesRepository } from '../repositories/typeorm-partition-likes.repository';
import { TypeORMPartitionAttributesRepository } from '../repositories/typeorm-partition-attributes.repository';
import { PartitionAttributeResponseDto, PartitionSystemAttributeDto } from '../dto/partition-attribute-response.dto';
import { PartitionMinioService } from './partition-minio.service';
import { PartitionSystemFiltersDto } from '../dto/partition-system-filters.dto';
import { PartitionSystemPageDto } from '../dto/partition-system-page.dto';
import { PartitionSystemResponseDto } from '../dto/partition-system-response.dto';
import { CreatePartitionSystemDto } from '../dto/create-partition-system.dto';
import { PublishPartitionSystemDto } from '../dto/publish-partition-system.dto';
import { PartitionLikeDto } from '../dto/partition-like.dto';
import { ApplyPartitionOrientationDto } from '../dto/apply-partition-orientation.dto';

// Файлы из формы создания черновика (FileFieldsInterceptor)
export interface PartitionMediaFiles {
  partitionPhoto?: Express.Multer.File[];
  partitionVideo?: Express.Multer.File[];
  partitionModel?: Express.Multer.File[];
}

// Код PostgreSQL для нарушения уникальности (второй черновик у пользователя)
const POSTGRES_UNIQUE_VIOLATION = '23505';

@Injectable()
export class PartitionSystemsService {
  private readonly logger = new Logger(PartitionSystemsService.name);

  constructor(
    private readonly partitionSystemsRepository: TypeORMPartitionSystemsRepository,
    private readonly partitionLikesRepository: TypeORMPartitionLikesRepository,
    private readonly partitionAttributesRepository: TypeORMPartitionAttributesRepository,
    private readonly partitionMinioService: PartitionMinioService,
    private readonly configService: ConfigService,
  ) {}

  // Справочник атрибутов для формы публикации
  async findAttributes(): Promise<PartitionAttributeResponseDto[]> {
    const partitionAttributes = await this.partitionAttributesRepository.findAll();
    return partitionAttributes.map((partitionAttribute) => new PartitionAttributeResponseDto({
      partitionAttributeId: partitionAttribute.partitionAttributeId,
      partitionAttributeName: partitionAttribute.partitionAttributeName,
      partitionAttributeUnit: partitionAttribute.partitionAttributeUnit,
    }));
  }

  // Список опубликованных конструкций с фильтром по диапазону Rw и пагинацией.
  // partitionCurrentUser = null — гость: признаки partitionIsLiked и partitionIsMine равны 0
  async findPublished(
    filters: PartitionSystemFiltersDto,
    partitionCurrentUser: PartitionCurrentUser | null,
  ): Promise<PartitionSystemPageDto> {
    const limit = filters.limit ?? 10;
    const page = filters.page ?? 1;
    const { items, total } = await this.partitionSystemsRepository.findPublished(
      filters.rwFrom,
      filters.rwTo,
      limit,
      (page - 1) * limit,
    );

    return {
      total,
      page,
      limit,
      data: await this.toResponseDtos(items, partitionCurrentUser?.partitionUserId ?? null),
    };
  }

  // Лента: без id — первая опубликованная; с id — эта конструкция;
  // с id и next=true — следующая после неё, после последней снова первая
  async getFeed(
    partitionCurrentUser: PartitionCurrentUser | null,
    partitionSystemId?: number,
    next?: boolean,
  ): Promise<PartitionSystemResponseDto> {
    let partitionSystem: PartitionSystemEntity | null;
    if (partitionSystemId === undefined) {
      partitionSystem = await this.partitionSystemsRepository.findFirstPublished();
    } else if (next) {
      partitionSystem =
        (await this.partitionSystemsRepository.findNextPublished(partitionSystemId)) ??
        (await this.partitionSystemsRepository.findFirstPublished());
    } else {
      partitionSystem = await this.partitionSystemsRepository.findPublishedById(partitionSystemId);
    }

    if (!partitionSystem) {
      throw new NotFoundException();
    }
    // Лента с ?next=true запускает отложенный пересчёт углов. Ответ ленты не ждёт расчёт.
    if (next) {
      this.requestPartitionOrientation(partitionSystem);
    }
    return this.toResponseDto(partitionSystem, partitionCurrentUser?.partitionUserId ?? null);
  }

  // Черновик текущего пользователя (не более одного), id не указывается
  async getDraft(partitionCurrentUser: PartitionCurrentUser): Promise<PartitionSystemResponseDto> {
    const partitionDraft = await this.partitionSystemsRepository.findDraftByCreator(
      partitionCurrentUser.partitionUserId,
    );
    if (!partitionDraft) {
      throw new NotFoundException();
    }
    return this.toResponseDto(partitionDraft, partitionCurrentUser.partitionUserId);
  }

  // Углы, которые прислал асинхронный сервис. В базу он сам не пишет:
  // ключ сверяется здесь, при несовпадении — 401.
  async applyPartitionOrientation(
    partitionSystemId: number,
    orientationDto: ApplyPartitionOrientationDto,
  ): Promise<PartitionSystemResponseDto> {
    const partitionAsyncToken = this.configService.get<string>('PARTITION_ASYNC_TOKEN') ?? 'soundrw8';
    if (orientationDto.partitionAsyncToken !== partitionAsyncToken) {
      throw new UnauthorizedException();
    }

    const partitionSystem = await this.partitionSystemsRepository.findPublishedById(partitionSystemId);
    if (!partitionSystem) {
      throw new NotFoundException();
    }

    const turnedPartitionSystem = await this.partitionSystemsRepository.update(partitionSystemId, {
      partitionYawDeg: orientationDto.partitionYawDeg,
      partitionPitchDeg: orientationDto.partitionPitchDeg,
    });
    return this.toResponseDto(turnedPartitionSystem, null);
  }

  // Создание черновика с фото и 3D-моделью: файлы в MinIO, ключи в БД.
  // Статус, создатель, дата и начальные углы модели вычисляются здесь, не приходят с клиента
  async createDraft(
    createDto: CreatePartitionSystemDto,
    files: PartitionMediaFiles,
    partitionCurrentUser: PartitionCurrentUser,
  ): Promise<PartitionSystemResponseDto> {
    // Не более одного черновика на пользователя
    const existingDraft = await this.partitionSystemsRepository.findDraftByCreator(
      partitionCurrentUser.partitionUserId,
    );
    if (existingDraft) {
      throw new NotFoundException();
    }

    // Фото и модель обязательны и должны быть нужного типа
    const partitionPhoto = files?.partitionPhoto?.[0];
    const partitionModel = files?.partitionModel?.[0];
    if (
      !partitionPhoto ||
      !partitionModel ||
      !this.partitionMinioService.isAllowedPartitionMedia(partitionPhoto, 'photo') ||
      !this.partitionMinioService.isAllowedPartitionMedia(partitionModel, 'model')
    ) {
      throw new BadRequestException();
    }

    // Сначала файлы в MinIO, затем запись в БД; при ошибке файлы удаляются
    const uploadedKeys: string[] = [];
    try {
      const partitionPhotoKey = await this.partitionMinioService.uploadPartitionMedia(partitionPhoto, 'photo');
      uploadedKeys.push(partitionPhotoKey);
      const partitionModelKey = await this.partitionMinioService.uploadPartitionMedia(partitionModel, 'model');
      uploadedKeys.push(partitionModelKey);

      const partitionDraft = await this.partitionSystemsRepository.create({
        partitionName: createDto.partitionName,
        partitionStatus: 'draft',
        partitionPhotoKey,
        partitionModelKey,
        partitionYawDeg: randomInt(0, 360),
        partitionPitchDeg: randomInt(-45, 46),
        partitionCreatedAt: new Date(),
        partitionCreatorId: partitionCurrentUser.partitionUserId,
      });
      return this.toResponseDto(partitionDraft, partitionCurrentUser.partitionUserId);
    } catch (error) {
      await Promise.all(uploadedKeys.map((key) => this.partitionMinioService.deleteFile(key)));

      // Параллельный запрос успел создать черновик: сработал уникальный индекс БД
      const driverError = error instanceof QueryFailedError
        ? (error.driverError as { code?: string })
        : undefined;
      if (driverError?.code === POSTGRES_UNIQUE_VIOLATION) {
        throw new NotFoundException();
      }
      throw error;
    }
  }

  // Публикация: только черновик текущего пользователя, draft → published.
  // Обратного перехода в черновик нет
  async publishDraft(
    publishDto: PublishPartitionSystemDto,
    partitionCurrentUser: PartitionCurrentUser,
  ): Promise<PartitionSystemResponseDto> {
    const partitionDraft = await this.partitionSystemsRepository.findDraftByCreator(
      partitionCurrentUser.partitionUserId,
    );
    if (!partitionDraft) {
      throw new NotFoundException();
    }

    // Атрибуты: без повторов (400) и только из справочника (404)
    if (publishDto.partitionAttributes) {
      const partitionAttributeIds = publishDto.partitionAttributes.map((attribute) => attribute.partitionAttributeId);
      if (new Set(partitionAttributeIds).size !== partitionAttributeIds.length) {
        throw new BadRequestException();
      }
      const foundCount = await this.partitionAttributesRepository.countByIds(partitionAttributeIds);
      if (foundCount !== partitionAttributeIds.length) {
        throw new NotFoundException();
      }
      await this.partitionAttributesRepository.replaceValues(
        partitionDraft.partitionSystemId,
        publishDto.partitionAttributes.map((attribute) => ({
          partitionAttributeId: attribute.partitionAttributeId,
          partitionAttributeValue: attribute.partitionAttributeValue,
        })),
      );
    }

    const partitionPublished = await this.partitionSystemsRepository.update(
      partitionDraft.partitionSystemId,
      {
        partitionDescription: publishDto.partitionDescription,
        partitionAcousticSummary: publishDto.partitionAcousticSummary,
        partitionThicknessMm: publishDto.partitionThicknessMm,
        soundIndexRw: publishDto.soundIndexRw,
        partitionStatus: 'published',
        partitionFormedAt: new Date(),
      },
    );
    return this.toResponseDto(partitionPublished, partitionCurrentUser.partitionUserId);
  }

  // Мягкое удаление: только своя неудалённая конструкция, статус → removed
  async removePartitionSystem(
    partitionSystemId: number,
    partitionCurrentUser: PartitionCurrentUser,
  ): Promise<void> {
    const partitionSystem = await this.partitionSystemsRepository.findActiveByIdAndCreator(
      partitionSystemId,
      partitionCurrentUser.partitionUserId,
    );
    if (!partitionSystem) {
      throw new NotFoundException();
    }

    await this.partitionSystemsRepository.softDelete(partitionSystemId);
  }

  // Лайк текущего пользователя: 1 — поставить, 0 — снять.
  // Только для опубликованных; в ответе обновлённая карточка
  async setPartitionLike(
    partitionSystemId: number,
    likeDto: PartitionLikeDto,
    partitionCurrentUser: PartitionCurrentUser,
  ): Promise<PartitionSystemResponseDto> {
    const partitionSystem = await this.partitionSystemsRepository.findPublishedById(partitionSystemId);
    if (!partitionSystem) {
      throw new NotFoundException();
    }

    if (likeDto.partitionLike === 1) {
      await this.partitionLikesRepository.create(partitionCurrentUser.partitionUserId, partitionSystemId);
    } else {
      await this.partitionLikesRepository.delete(partitionCurrentUser.partitionUserId, partitionSystemId);
    }

    return this.toResponseDto(partitionSystem, partitionCurrentUser.partitionUserId);
  }

  private async toResponseDto(
    partitionSystem: PartitionSystemEntity,
    partitionUserId: number | null,
  ): Promise<PartitionSystemResponseDto> {
    const [partitionSystemDto] = await this.toResponseDtos([partitionSystem], partitionUserId);
    return partitionSystemDto;
  }

  // Не ждём ответ: сервис считает 5–10 секунд и сам присылает новые углы.
  private requestPartitionOrientation(partitionSystem: PartitionSystemEntity): void {
    const url = this.configService.get<string>('PARTITION_ORIENTATION_URL')
      ?? 'http://localhost:8000/api/partition-orientation';
    const partitionAsyncToken = this.configService.get<string>('PARTITION_ASYNC_TOKEN') ?? 'soundrw8';

    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partitionSystemId: partitionSystem.partitionSystemId,
        partitionYawDeg: partitionSystem.partitionYawDeg,
        partitionPitchDeg: partitionSystem.partitionPitchDeg,
        partitionThicknessMm: partitionSystem.partitionThicknessMm ?? 0,
        soundIndexRw: partitionSystem.soundIndexRw ?? 0,
        partitionAsyncToken,
      }),
    }).catch((error: unknown) => {
      this.logger.warn(`Не удалось запросить поворот модели: ${(error as Error).message}`);
    });
  }

  // Сущности → единый DTO: лайки двумя запросами на весь набор,
  // подписанные ссылки MinIO вместо ключей, признаки 0/1 для текущего пользователя
  private async toResponseDtos(
    partitionSystems: PartitionSystemEntity[],
    partitionUserId: number | null,
  ): Promise<PartitionSystemResponseDto[]> {
    const partitionSystemIds = partitionSystems.map((partitionSystem) => partitionSystem.partitionSystemId);

    const [partitionLikesCounts, partitionLikedIds, partitionAttributeValues] = await Promise.all([
      this.partitionLikesRepository.countBySystemIds(partitionSystemIds),
      // У гостя лайков нет
      partitionUserId === null
        ? Promise.resolve(new Set<number>())
        : this.partitionLikesRepository.findLikedSystemIds(partitionUserId, partitionSystemIds),
      this.partitionAttributesRepository.findValuesBySystemIds(partitionSystemIds),
    ]);

    return Promise.all(
      partitionSystems.map(async (partitionSystem) => {
        const [partitionPhotoUrl, partitionVideoUrl, partitionModelUrl] = await Promise.all([
          this.partitionMinioService.getSignedUrl(partitionSystem.partitionPhotoKey),
          this.partitionMinioService.getSignedUrl(partitionSystem.partitionVideoKey),
          this.partitionMinioService.getSignedUrl(partitionSystem.partitionModelKey),
        ]);

        return new PartitionSystemResponseDto({
          partitionSystemId: partitionSystem.partitionSystemId,
          partitionName: partitionSystem.partitionName,
          partitionDescription: partitionSystem.partitionDescription,
          partitionAcousticSummary: partitionSystem.partitionAcousticSummary,
          partitionThicknessMm: partitionSystem.partitionThicknessMm,
          soundIndexRw: partitionSystem.soundIndexRw,
          partitionPhotoUrl,
          partitionVideoUrl,
          partitionModelUrl,
          partitionYawDeg: partitionSystem.partitionYawDeg,
          partitionPitchDeg: partitionSystem.partitionPitchDeg,
          partitionLikesCount: partitionLikesCounts.get(partitionSystem.partitionSystemId) ?? 0,
          partitionIsLiked: partitionLikedIds.has(partitionSystem.partitionSystemId) ? 1 : 0,
          partitionIsMine: partitionSystem.partitionCreatorId === partitionUserId ? 1 : 0,
          partitionAttributes: (partitionAttributeValues.get(partitionSystem.partitionSystemId) ?? []).map(
            (value) => new PartitionSystemAttributeDto({
              partitionAttributeId: value.partitionAttributeId,
              partitionAttributeName: value.partitionAttribute.partitionAttributeName,
              partitionAttributeUnit: value.partitionAttribute.partitionAttributeUnit,
              partitionAttributeValue: value.partitionAttributeValue,
            }),
          ),
        });
      }),
    );
  }
}
