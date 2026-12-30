/**
 * Files Router: the names of the pod's storage buckets, for pod admins (the
 * desktop app's storage widget). A stored file is read through its record,
 * with the reader's own right (`utils/stored-file-access.ts`).
 */

import { router, podAdminProcedure } from "../trpc.js";
import { S3Client, ListBucketsCommand, type Bucket } from "@aws-sdk/client-s3";

// Get MinIO client from environment
const getS3Client = (): S3Client => {
  const accessKeyId = process.env.MINIO_ACCESS_KEY;
  const secretAccessKey = process.env.MINIO_SECRET_KEY;
  // Fail closed — never fall back to the well-known "minioadmin" default, which
  // would leave object storage accessible with public credentials.
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(
      "MINIO_ACCESS_KEY and MINIO_SECRET_KEY must be set to access object storage."
    );
  }
  return new S3Client({
    region: process.env.MINIO_REGION || "us-east-1",
    endpoint: process.env.MINIO_ENDPOINT || "http://localhost:9000",
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
    forcePathStyle: true,
  });
};

export const filesRouter = router({
  /**
   * List buckets
   */
  listBuckets: podAdminProcedure.query(async () => {
    try {
      const client = getS3Client();
      const response = await client.send(new ListBucketsCommand({}));

      return {
        buckets: (response.Buckets || []).map((b: Bucket) => ({
          name: b.Name || "unknown",
          createdAt: b.CreationDate?.toISOString() || null,
        })),
      };
    } catch (error) {
      console.error("Failed to list buckets:", error);
      return { buckets: [] };
    }
  }),
});
