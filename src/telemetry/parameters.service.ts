import { Injectable } from '@nestjs/common';
import { Parameter } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Supported parameters, read from the database and cached for 60 s per process
 * (ingestion must not hit the parameters table on every request).
 */
@Injectable()
export class ParametersService {
  private cache?: { at: number; byName: Map<string, Parameter> };
  private static readonly TTL_MS = 60_000;

  constructor(private readonly prisma: PrismaService) {}

  async all(): Promise<Map<string, Parameter>> {
    if (this.cache && Date.now() - this.cache.at < ParametersService.TTL_MS) return this.cache.byName;
    const rows = await this.prisma.parameter.findMany();
    this.cache = { at: Date.now(), byName: new Map(rows.map((p) => [p.name, p])) };
    return this.cache.byName;
  }

  invalidate(): void {
    this.cache = undefined;
  }
}
