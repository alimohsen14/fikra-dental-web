import { AsyncLocalStorage } from 'node:async_hooks';
import { ForbiddenException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../generated/prisma/client.js';
import { getTenantClinicId } from './tenant-context.js';
import { scopeArgs, TENANT_MODELS } from './tenant-scope.js';
import { getTenantDatabaseUrl } from '../config/env.js';

/** The open transaction of `TenantPrismaService.transaction()`, if the current code runs inside one. */
const openTransaction = new AsyncLocalStorage<Prisma.TransactionClient>();

/** TESTS ONLY: the raw open transaction (no clinic filter), to prove Row Level Security still guards it. */
export function rawOpenTransactionForTests(): Prisma.TransactionClient | undefined {
  return openTransaction.getStore();
}

/** `Treatment` -> `treatment`, the name of the model on a Prisma client. */
const delegateName = (model: string) => model.charAt(0).toLowerCase() + model.slice(1);

function createTenantClient(base: PrismaClient) {
  return base.$extends({
    name: 'tenant-scope',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model)) {
            // e.g. Clinic or RefreshToken: those belong to the raw PrismaService, not here.
            throw new Error(`Model "${model}" is not available on the tenant client`);
          }
          const clinicId = getTenantClinicId();
          if (!clinicId) throw new ForbiddenException();
          const scoped = scopeArgs(operation, args as Record<string, unknown>, clinicId) as typeof args;
          // Inside transaction(): run on that transaction, whose clinic was already set for Row Level Security.
          const tx = openTransaction.getStore();
          if (tx) {
            const delegate = (tx as unknown as Record<string, Record<string, (a: unknown) => Promise<unknown>>>)[delegateName(model)];
            return delegate[operation](scoped);
          }
          // Layer 1 (above): the clinic filter. Layer 2 (here): tell PostgreSQL which clinic this
          // transaction is for; its Row Level Security policies enforce it even if layer 1 had a bug.
          const [, result] = await base.$transaction([
            base.$executeRaw`SELECT set_config('app.clinic_id', ${clinicId}, TRUE)`,
            query(scoped),
          ]);
          return result;
        },
      },
    },
  });
}

export type TenantClient = ReturnType<typeof createTenantClient>;

/**
 * Use `tenant.db` for ANY query on clinic data. It adds the clinic filter automatically and runs
 * under the restricted `fikra_app` database role, so PostgreSQL itself refuses cross-clinic access.
 * It has its own connection pool (TENANT_DATABASE_URL), separate from the raw PrismaService.
 */
@Injectable()
export class TenantPrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly client: PrismaClient;
  readonly db: TenantClient;

  constructor() {
    this.client = new PrismaClient({ adapter: new PrismaPg({ connectionString: getTenantDatabaseUrl() }) });
    this.db = createTenantClient(this.client);
  }

  /**
   * Several reads and writes that must happen together (all or nothing), for example: lock a treatment, check what is
   * still owed, save the payment and its audit line. Inside `fn` use the given `tx` (it is `tenant.db`): every query
   * still gets the clinic filter (layer 1) and runs in ONE database transaction as `fikra_app` with the clinic set for
   * Row Level Security (layer 2). A call made while a transaction is already open joins it.
   */
  async transaction<T>(fn: (tx: TenantClient) => Promise<T>): Promise<T> {
    if (openTransaction.getStore()) return fn(this.db);
    const clinicId = getTenantClinicId();
    if (!clinicId) throw new ForbiddenException();
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.clinic_id', ${clinicId}, TRUE)`;
      return openTransaction.run(tx, () => fn(this.db));
    });
  }

  async onModuleInit(): Promise<void> {
    await this.client.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
  }
}
