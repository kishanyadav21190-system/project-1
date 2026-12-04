import { cloudinary, isCloudinaryConfigured } from '../config/cloudinary';
import { ALLOWED_VIDEO_FORMATS, env } from '../config/env';
import { AppError } from '../utils/AppError';

export interface SignedVideoUploadParams {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  signature: string;
  folder: string;
  publicId: string;
  fullPublicId: string;
  uploadUrl: string;
  resourceType: 'video';
  allowedFormats: readonly string[];
  maxFileSizeBytes: number;
  maxDurationSeconds: number;
  chunkSizeBytes: number;
}

export interface VerifiedVideoAsset {
  publicId: string;
  secureUrl: string;
  thumbnailUrl: string;
  duration: number | null;
  format: string;
  fileSize: number;
  width: number | null;
  height: number | null;
}

interface CloudinaryVideoResource {
  public_id: string;
  resource_type: string;
  secure_url?: string;
  format?: string;
  bytes?: number;
  duration?: number;
  width?: number;
  height?: number;
}

function ensureCloudinaryReady(): void {
  if (!isCloudinaryConfigured()) {
    throw new AppError(
      'Cloudinary credentials are not configured on the server',
      503,
      'CLOUDINARY_NOT_CONFIGURED'
    );
  }
}

export class StorageService {
  /**
   * Generate signed Cloudinary upload parameters for direct browser-to-Cloudinary upload.
   * Supports both single-request uploads and chunked uploads for large recordings.
   */
  generateSignedUploadParams(publicIdSlug: string): SignedVideoUploadParams {
    ensureCloudinaryReady();

    const timestamp = Math.floor(Date.now() / 1000);
    const folder = env.CLOUDINARY_UPLOAD_FOLDER;
    const allowedFormatsStr = ALLOWED_VIDEO_FORMATS.join(',');

    const paramsToSign: Record<string, string | number> = {
      allowed_formats: allowedFormatsStr,
      folder,
      public_id: publicIdSlug,
      timestamp,
    };

    const signature = cloudinary.utils.api_sign_request(
      paramsToSign,
      env.CLOUDINARY_API_SECRET
    );

    const fullPublicId = `${folder}/${publicIdSlug}`;

    return {
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      apiKey: env.CLOUDINARY_API_KEY,
      timestamp,
      signature,
      folder,
      publicId: publicIdSlug,
      fullPublicId,
      uploadUrl: `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/video/upload`,
      resourceType: 'video',
      allowedFormats: ALLOWED_VIDEO_FORMATS,
      maxFileSizeBytes: env.MAX_VIDEO_FILE_SIZE_BYTES,
      maxDurationSeconds: env.MAX_VIDEO_DURATION_SECONDS,
      chunkSizeBytes: 20 * 1024 * 1024, // 20 MB chunks for large video uploads
    };
  }

  /**
   * Fetch and verify an uploaded video asset directly from Cloudinary Admin API.
   * Never trusts client-supplied URLs or metadata without server-side verification.
   */
  async verifyAndFetchVideoAsset(fullPublicId: string): Promise<VerifiedVideoAsset> {
    ensureCloudinaryReady();

    let resource: CloudinaryVideoResource;
    try {
      resource = (await cloudinary.api.resource(fullPublicId, {
        resource_type: 'video',
        media_metadata: true,
      })) as CloudinaryVideoResource;
    } catch (error: unknown) {
      const statusCode =
        typeof error === 'object' && error !== null && 'http_code' in error
          ? Number((error as { http_code?: number }).http_code)
          : 502;

      if (statusCode === 404) {
        throw new AppError(
          'Uploaded video asset was not found on Cloudinary',
          404,
          'CLOUDINARY_ASSET_NOT_FOUND'
        );
      }

      throw new AppError(
        'Failed to verify video asset with Cloudinary',
        502,
        'CLOUDINARY_VERIFICATION_FAILED'
      );
    }

    if (resource.resource_type !== 'video') {
      throw new AppError(
        'Uploaded asset is not a valid video resource',
        400,
        'INVALID_ASSET_TYPE'
      );
    }

    const format = (resource.format ?? '').toLowerCase();
    if (!ALLOWED_VIDEO_FORMATS.includes(format as (typeof ALLOWED_VIDEO_FORMATS)[number])) {
      throw new AppError(
        `Unsupported video format "${format}". Allowed formats: ${ALLOWED_VIDEO_FORMATS.join(', ')}`,
        400,
        'UNSUPPORTED_VIDEO_FORMAT'
      );
    }

    const fileSize = Number(resource.bytes ?? 0);
    if (fileSize <= 0 || fileSize > env.MAX_VIDEO_FILE_SIZE_BYTES) {
      throw new AppError(
        `Video file size (${fileSize} bytes) exceeds allowed limit`,
        400,
        'VIDEO_FILE_SIZE_EXCEEDED'
      );
    }

    const duration =
      typeof resource.duration === 'number' && Number.isFinite(resource.duration)
        ? Math.round(resource.duration)
        : null;

    if (duration !== null && duration > env.MAX_VIDEO_DURATION_SECONDS) {
      throw new AppError(
        `Video duration (${duration}s) exceeds maximum allowed limit of ${env.MAX_VIDEO_DURATION_SECONDS}s`,
        400,
        'VIDEO_DURATION_EXCEEDED'
      );
    }

    const secureUrl =
      resource.secure_url && resource.secure_url.startsWith('https://')
        ? resource.secure_url
        : this.generateSecurePlaybackUrl(resource.public_id);

    const thumbnailUrl = this.generateThumbnailUrl(resource.public_id);

    return {
      publicId: resource.public_id,
      secureUrl,
      thumbnailUrl,
      duration,
      format,
      fileSize,
      width: typeof resource.width === 'number' ? resource.width : null,
      height: typeof resource.height === 'number' ? resource.height : null,
    };
  }

  /**
   * Generate a secure HTTPS playback URL for a Cloudinary video public ID.
   */
  generateSecurePlaybackUrl(publicId: string): string {
    ensureCloudinaryReady();
    return cloudinary.url(publicId, {
      resource_type: 'video',
      secure: true,
    });
  }

  /**
   * Generate a secure HTTPS thumbnail image URL for a Cloudinary video.
   */
  generateThumbnailUrl(publicId: string): string {
    ensureCloudinaryReady();
    return cloudinary.url(publicId, {
      resource_type: 'video',
      format: 'jpg',
      secure: true,
      transformation: [
        { width: 640, height: 360, crop: 'fill', gravity: 'auto', start_offset: 'auto' },
      ],
    });
  }

  /**
   * Delete a video asset from Cloudinary safely (ignoring already-missing assets).
   */
  async deleteVideoAsset(publicId: string): Promise<{ deleted: boolean; result: string }> {
    ensureCloudinaryReady();

    try {
      const response = (await cloudinary.uploader.destroy(publicId, {
        resource_type: 'video',
        invalidate: true,
      })) as { result?: string };

      const result = response?.result ?? 'unknown';
      return {
        deleted: result === 'ok' || result === 'not found',
        result,
      };
    } catch {
      throw new AppError(
        'Failed to delete video asset from Cloudinary',
        502,
        'CLOUDINARY_DELETE_FAILED'
      );
    }
  }
}

export const storageService = new StorageService();
