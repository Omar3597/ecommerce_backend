import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export class CartRepo {
  getOrCreateCart(userId: string) {
    return prisma.cart.upsert({
      where: { userId },
      update: {},
      create: { userId },
    });
  }

  findCartByUserId(userId: string) {
    return prisma.cart.findUnique({
      where: { userId },
      select: {
        id: true,
        items: {
          select: {
            id: true,
            quantity: true,
            product: {
              select: {
                id: true,
                name: true,
                price: true,
                stock: true,
                isHidden: true,
              },
            },
          },
          orderBy: { product: { name: "asc" } },
        },
      },
    });
  }

  findProductForCart(productId: string) {
    return prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, isHidden: true, stock: true },
    });
  }

  createCartItem(cartId: string, productId: string, quantity: number) {
    return prisma.cartItem.create({
      data: {
        cartId,
        productId,
        quantity,
      },
    });
  }

  findCartItemForUser(userId: string, itemId: string) {
    return prisma.cartItem.findFirst({
      where: { id: itemId, cart: { userId } },
      select: {
        id: true,
        product: {
          select: { stock: true, isHidden: true },
        },
      },
    });
  }

  updateCartItemQuantity(itemId: string, quantity: number) {
    return prisma.cartItem.update({
      where: { id: itemId },
      data: { quantity },
      select: { id: true, quantity: true },
    });
  }

  findCartIdByUserId(userId: string) {
    return prisma.cart.findUnique({
      where: { userId },
      select: { id: true },
    });
  }

  deleteCartItemByCartId(itemId: string, cartId: string) {
    return prisma.cartItem.deleteMany({
      where: { id: itemId, cartId },
    });
  }

  deleteCartItemsByCartId(cartId: string) {
    return prisma.cartItem.deleteMany({
      where: { cartId },
    });
  }
}

// ─── Used by the order module (checkout) ─────────────────────────────────────

type Db = Prisma.TransactionClient | PrismaClient;

/** The user's cart with the product data checkout needs. */
export function findCartForCheckout(userId: string, db: Db = prisma) {
  return db.cart.findUnique({
    where: { userId },
    select: {
      id: true,
      items: {
        select: {
          id: true,
          quantity: true,
          product: {
            select: {
              id: true,
              name: true,
              summary: true,
              price: true,
              stock: true,
              isHidden: true,
            },
          },
        },
      },
    },
  });
}

/**
 * Deletes exactly the given items (same id and quantity) from the cart.
 * Returns how many were deleted.
 */
export async function deleteExactCartItems(
  cartId: string,
  items: { id: string; quantity: number }[],
  db: Db = prisma,
): Promise<number> {
  const { count } = await db.cartItem.deleteMany({
    where: {
      cartId,
      OR: items.map((item) => ({ id: item.id, quantity: item.quantity })),
    },
  });
  return count;
}
