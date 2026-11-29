// MinIO (S3-compatible) storage layer for the pure-PostgreSQL foundation.
//
// Two clients, both with forcePathStyle (mandatory for MinIO):
//   * internal client (MINIO_ENDPOINT) — server-side get/put/delete and
//     bucket management (e.g. http://minio:9000 inside Docker);
//   * public signer (MINIO_PUBLIC_ENDPOINT) — presigned URLs the browser can
//     reach (e.g. http://localhost:9000).
//
// The public.storage_objects registry table replaces the Supabase
// storage.objects dependency: put/delete keep it in sync, and
// signalStorageObjectChanged replaces the removed SQL trigger by invalidating
// dependent assurance results when a file is overwritten or deleted.
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { query, queryOne } from '@/lib/db/pool';

export const DEFAULT_BUCKET = process.env.MINIO_BUCKET ?? 'project-evidence';
/** Bucket for generated report exports (docx/pdf/xlsx), separate from evidence. */
export const REPORTS_BUCKET = process.env.MINIO_REPORTS_BUCKET ?? 'project-reports';

interface MinioClients {
  internal: S3Client;
  public: S3Client;
}

const globalRef = globalThis as unknown as { __xassMinioClients?: MinioClients };

function readRequiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function endpoint(name: string, fallback?: string): string {
  return process.env[name] ?? fallback ?? readRequiredEnv(name);
}

function createClient(endpointUrl: string): S3Client {
  return new S3Client({
    endpoint: endpointUrl,
    region: process.env.MINIO_REGION ?? 'us-east-1',
    credentials: {
      accessKeyId: readRequiredEnv('MINIO_ACCESS_KEY'),
      secretAccessKey: readRequiredEnv('MINIO_SECRET_KEY'),
    },
    // MinIO requires path-style addressing (no virtual-host buckets).
    forcePathStyle: true,
  });
}

/** Internal (server-side) + public (presigner) MinIO clients, cached on globalThis. */
export function getMinioClients(): MinioClients {
  if (!globalRef.__xassMinioClients) {
    const internalEndpoint = endpoint('MINIO_ENDPOINT');
    const publicEndpoint = endpoint('MINIO_PUBLIC_ENDPOINT', internalEndpoint);
    const internal = createClient(internalEndpoint);
    const publicClient = createClient(publicEndpoint);
    globalRef.__xassMinioClients = {
      internal,
      public: publicClient,
    };
  }
  return globalRef.__xassMinioClients;
}

/** Create the bucket when missing (idempotent). */
export async function ensureBucket(bucket: string = DEFAULT_BUCKET): Promise<void> {
  const { internal } = getMinioClients();
  try {
    await internal.send(new HeadBucketCommand({ Bucket: bucket }));
    return;
  } catch {
    // fall through to CreateBucket
  }
  await internal.send(new CreateBucketCommand({ Bucket: bucket }));
}

export interface StoredObjectInfo {
  contentType: string | undefined;
  contentLength: number | undefined;
}

/** Server-side upload; keeps public.storage_objects registry in sync. */
export async function putObject(
  key: string,
  body: Buffer | Uint8Array | string,
  contentType?: string,
  bucket: string = DEFAULT_BUCKET,
): Promise<StoredObjectInfo> {
  const { internal } = getMinioClients();
  const payload = Buffer.isBuffer(body) || body instanceof Uint8Array ? body : Buffer.from(body, 'utf8');
  const response = await internal.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: payload,
    ...(contentType ? { ContentType: contentType } : {}),
  }));
  const info: StoredObjectInfo = {
    contentType,
    contentLength: payload.byteLength,
  };
  await upsertStorageObjectRegistry(bucket, key, payload.byteLength, contentType, response.ETag);
  return info;
}

/** Server-side download as a Buffer. */
export async function getObject(
  key: string,
  bucket: string = DEFAULT_BUCKET,
): Promise<{ body: Buffer; info: StoredObjectInfo }> {
  const { internal } = getMinioClients();
  const response = await internal.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const bytes = await response.Body?.transformToByteArray();
  if (!bytes) {
    throw new Error(`MinIO object ${bucket}/${key} has no body.`);
  }
  return {
    body: Buffer.from(bytes),
    info: {
      contentType: response.ContentType,
      contentLength: response.ContentLength,
    },
  };
}

/** Server-side delete; removes the registry row as well. */
export async function deleteObject(key: string, bucket: string = DEFAULT_BUCKET): Promise<void> {
  const { internal } = getMinioClients();
  await internal.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  await query('delete from public.storage_objects where bucket_id = $1 and name = $2', [bucket, key]);
}

/**
 * Browser-facing presigned PUT URL, signed against MINIO_PUBLIC_ENDPOINT so
 * the browser can upload straight to MinIO. Expires in expiresInSec seconds.
 */
export async function createPresignedPutUrl(
  key: string,
  contentType: string,
  expiresInSec: number = 900,
  bucket: string = DEFAULT_BUCKET,
): Promise<string> {
  const { public: publicClient } = getMinioClients();
  return getSignedUrl(publicClient, new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType,
  }), { expiresIn: Math.max(1, Math.min(Math.floor(expiresInSec), 60 * 60 * 24)) });
}

/**
 * Browser-facing presigned GET URL for a private object (e.g. report export
 * download). When downloadName is given the browser saves under that file name.
 */
export async function createPresignedGetUrl(
  key: string,
  expiresInSec: number = 600,
  bucket: string = DEFAULT_BUCKET,
  downloadName?: string,
): Promise<string> {
  const { public: publicClient } = getMinioClients();
  return getSignedUrl(publicClient, new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ...(downloadName
      ? { ResponseContentDisposition: `attachment; filename="${downloadName.replace(/"/g, "")}"` }
      : {}),
  }), { expiresIn: Math.max(1, Math.min(Math.floor(expiresInSec), 60 * 60 * 24)) });
}

async function upsertStorageObjectRegistry(
  bucket: string,
  key: string,
  size: number,
  contentType?: string,
  etag?: string,
): Promise<void> {
  const metadata = { size, ...(contentType ? { contentType } : {}), ...(etag ? { etag } : {}) };
  await query(
    `insert into public.storage_objects (bucket_id, name, metadata, updated_at)
     values ($1, $2, $3::jsonb, now())
     on conflict (bucket_id, name) do update
       set metadata = excluded.metadata,
           updated_at = now()`,
    [bucket, key, JSON.stringify(metadata)],
  );
}

/**
 * Registry upsert for objects the server never pushed itself — the browser
 * uploads through a presigned PUT, so finalize registers the verified object
 * here (the pure-PostgreSQL replacement of Supabase's storage.objects rows).
 */
export async function registerStorageObject(
  bucket: string,
  key: string,
  size: number,
  contentType?: string,
): Promise<void> {
  await upsertStorageObjectRegistry(bucket, key, size, contentType);
}

/**
 * Application-side replacement for the removed storage.objects SQL trigger
 * (202611050003): when a document's file is overwritten or deleted, dependent
 * assurance reference results must be invalidated for its project.
 */
export async function signalStorageObjectChanged(projectId: string, documentId: string): Promise<void> {
  const document = await queryOne<{ id: string }>(
    'select id from public.documents where id = $1::uuid and project_id = $2::uuid limit 1',
    [documentId, projectId],
  );
  if (!document) {
    return;
  }
  await query('select public.invalidate_assurance_reference_results($1::uuid)', [projectId]);
}
