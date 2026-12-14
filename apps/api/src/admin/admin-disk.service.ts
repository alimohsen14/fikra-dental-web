import { statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import { getUploadDir } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';

/**
 * How full the server's disk is, for the platform panel. Measured on the disk that holds the uploads folder (the same
 * disk as the database and the nightly backups on our one server). Only totals: no clinic data, no file names.
 */
@Injectable()
export class AdminDiskService {
  constructor(private readonly prisma: PrismaService) {}

  async disk() {
    const s = await statfs(resolve(getUploadDir())).catch(() => statfs('.'));
    const totalBytes = s.blocks * s.bsize;
    const freeBytes = s.bavail * s.bsize; // what a normal user (the API) can still write
    // Pictures as the app counts them (X-rays + cheque photos of every clinic). Raw client: totals across clinics.
    const [xrays, cheques] = await Promise.all([
      this.prisma.xRay.aggregate({ _sum: { size: true } }),
      this.prisma.cheque.aggregate({ _sum: { imageSize: true } }),
    ]);
    return {
      totalBytes,
      freeBytes,
      usedBytes: totalBytes - freeBytes,
      picturesBytes: (xrays._sum.size ?? 0) + (cheques._sum.imageSize ?? 0),
    };
  }
}
