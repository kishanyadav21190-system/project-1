import type { SignedUploadParamsDto } from './api';

export interface CloudinaryUploadResult {
  public_id: string;
  secure_url: string;
  duration?: number;
  format?: string;
  bytes?: number;
}

function buildFormData(
  chunkOrFile: Blob,
  fileName: string,
  params: SignedUploadParamsDto
): FormData {
  const formData = new FormData();
  formData.append('file', chunkOrFile, fileName);
  formData.append('api_key', params.apiKey);
  formData.append('timestamp', String(params.timestamp));
  formData.append('signature', params.signature);
  formData.append('folder', params.folder);
  formData.append('public_id', params.publicId);
  formData.append('allowed_formats', params.allowedFormats.join(','));
  return formData;
}

function sendXhr(
  url: string,
  formData: FormData,
  headers: Record<string, string>,
  onProgress: (loaded: number, total: number) => void
): Promise<CloudinaryUploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);

    Object.entries(headers).forEach(([key, value]) => {
      xhr.setRequestHeader(key, value);
    });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded, event.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as CloudinaryUploadResult);
        } catch {
          reject(new Error('Invalid response from Cloudinary'));
        }
        return;
      }

      try {
        const errBody = JSON.parse(xhr.responseText) as {
          error?: { message?: string };
        };
        reject(
          new Error(
            errBody.error?.message || `Cloudinary upload failed (${xhr.status})`
          )
        );
      } catch {
        reject(new Error(`Cloudinary upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading video to Cloudinary'));
    };

    xhr.send(formData);
  });
}

/**
 * Uploads a video file or recorded Blob directly to Cloudinary using backend-signed parameters.
 * Automatically switches to Cloudinary chunked uploads for large files (> chunkSizeBytes).
 */
export async function uploadVideoToCloudinary(
  fileOrBlob: Blob,
  fileName: string,
  params: SignedUploadParamsDto,
  onProgress: (percent: number) => void
): Promise<CloudinaryUploadResult> {
  const totalSize = fileOrBlob.size;
  const chunkSize = params.chunkSizeBytes || 20 * 1024 * 1024;

  if (totalSize <= chunkSize) {
    const formData = buildFormData(fileOrBlob, fileName, params);
    return sendXhr(params.uploadUrl, formData, {}, (loaded, total) => {
      const pct = Math.min(99, Math.round((loaded / Math.max(total, 1)) * 100));
      onProgress(pct);
    });
  }

  const uniqueUploadId = `st_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  let start = 0;
  let lastResult: CloudinaryUploadResult | null = null;

  while (start < totalSize) {
    const end = Math.min(start + chunkSize, totalSize);
    const slice = fileOrBlob.slice(start, end);
    const formData = buildFormData(slice, fileName, params);

    const chunkResult = await sendXhr(
      params.uploadUrl,
      formData,
      {
        'X-Unique-Upload-Id': uniqueUploadId,
        'Content-Range': `bytes ${start}-${end - 1}/${totalSize}`,
      },
      (loaded) => {
        const overallLoaded = start + loaded;
        const pct = Math.min(99, Math.round((overallLoaded / totalSize) * 100));
        onProgress(pct);
      }
    );

    lastResult = chunkResult;
    start = end;
  }

  if (!lastResult) {
    throw new Error('Chunked upload did not return an asset response');
  }

  return lastResult;
}
