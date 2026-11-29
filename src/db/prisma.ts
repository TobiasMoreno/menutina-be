import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
export const PRISMA = Symbol('prisma');
export type Db = PrismaClient;
export type Tx = Prisma.TransactionClient;
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2002'
  );
}
