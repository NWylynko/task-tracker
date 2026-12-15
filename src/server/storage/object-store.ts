import "server-only";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { s3Settings, type S3Settings } from "@/server/env";

/**
 * Attachment bytes live in S3-compatible storage (any server speaking the S3
 * API: versitygw, Garage, SeaweedFS, R2, AWS). The app always streams them
 * itself; it never hands out presigned or public URLs.
 */
export type ObjectStore = {
  put(
    key: string,
    body: ReadableStream<Uint8Array>,
    contentType: string,
  ): Promise<void>;
  /** The object's bytes, or the inclusive byte range; null if missing. */
  get(
    key: string,
    range?: { start: number; end: number },
  ): Promise<ReadableStream<Uint8Array> | null>;
  delete(key: string): Promise<void>;
};

const PART_SIZE = 5 * 1024 * 1024;

export function createObjectStore(settings: S3Settings): ObjectStore {
  const client = new S3Client({
    endpoint: settings.endpoint,
    region: settings.region,
    forcePathStyle: settings.forcePathStyle,
    credentials: {
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey,
    },
    // Only compute checksums when an operation requires them: not every
    // S3-compatible server supports the newer flexible checksums.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  const bucket = settings.bucket;

  return {
    async put(key, body, contentType) {
      // Multipart, so a large video streams through in 5 MB parts instead of
      // being held in memory; parts are cleaned up if the stream fails.
      const upload = new Upload({
        client,
        params: {
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        },
        partSize: PART_SIZE,
        queueSize: 2,
        leavePartsOnError: false,
      });
      await upload.done();
    },
    async get(key, range) {
      try {
        const result = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: key,
            ...(range
              ? { Range: `bytes=${String(range.start)}-${String(range.end)}` }
              : {}),
          }),
        );
        return result.Body?.transformToWebStream() ?? null;
      } catch (error) {
        if (error instanceof NoSuchKey) return null;
        throw error;
      }
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

const globalForStore = globalThis as unknown as {
  __trackerObjectStore?: { settings: string; store: ObjectStore };
};

/** The configured store, or null when attachments are turned off. */
export function objectStore(): ObjectStore | null {
  const settings = s3Settings();
  if (!settings) return null;
  const fingerprint = JSON.stringify(settings);
  const cached = globalForStore.__trackerObjectStore;
  if (cached?.settings === fingerprint) return cached.store;
  const store = createObjectStore(settings);
  globalForStore.__trackerObjectStore = { settings: fingerprint, store };
  return store;
}
