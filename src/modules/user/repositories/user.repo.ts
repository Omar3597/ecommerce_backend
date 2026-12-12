import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  createdAt: true,
} as const;

export class UserRepo {
  updateProfile(userId: string, name: string) {
    return prisma.user.update({
      where: { id: userId },
      data: { name },
      select: userSelect,
    });
  }

  updatePasswordAndRevokeAllTokens(userId: string, hashedPassword: string) {
    return prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: { password: hashedPassword, passwordChangedAt: new Date() },
      }),
      prisma.refreshToken.deleteMany({
        where: { userId },
      }),
    ]);
  }

  isEmailTaken(email: string) {
    return prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
  }

  setPendingEmail(userId: string, pendingEmail: string) {
    return prisma.user.update({
      where: { id: userId },
      data: { pendingEmail },
    });
  }

  updateEmailAndClearPending(userId: string, email: string) {
    return prisma.user.update({
      where: { id: userId },
      data: {
        email,
        pendingEmail: null,
      },
    });
  }
}

// ─── Used by the order module (notifications) ────────────────────────────────

/** Name and email to notify a user; `null` if the user is gone. */
export function findUserContact(
  userId: string,
  db: Prisma.TransactionClient | PrismaClient = prisma,
) {
  return db.user.findUnique({
    where: { id: userId },
    select: { email: true, name: true },
  });
}
