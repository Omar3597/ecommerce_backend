import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { buildPrismaArgs } from "@/shared/utils/query.engine";
import { productQuery } from "@/modules/product/utils/product.query";
import {
  CreateProductInput,
  UpdateProductInput,
} from "@/modules/product/validators/product.validator";
import { Prisma } from "@prisma/client";

const productAdminSelect: Prisma.ProductSelect = {
  id: true,
  name: true,
  slug: true,
  summary: true,
  description: true,
  price: true,
  stock: true,
  isHidden: true,
  category: {
    select: { id: true, name: true, slug: true },
  },
  productImages: {
    select: { id: true, url: true, publicId: true, sortOrder: true },
    orderBy: { sortOrder: "asc" },
  },
  createdAt: true,
  updatedAt: true,
} as const;

const productDetailsSelect: Prisma.ProductSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  ratingAvg: true,
  ratingCount: true,
  summary: true,
  price: true,
  stock: true,
  category: { select: { id: true, name: true } },
  productImages: {
    select: { id: true, url: true, sortOrder: true },
    orderBy: { sortOrder: "asc" },
  },
  reviews: {
    select: {
      id: true,
      comment: true,
      rating: true,
      createdAt: true,
      updatedAt: true,
      user: { select: { id: true, name: true } },
    },
    take: 5,
  },
} as const;

export class ProductRepo {
  public findCategoryById(categoryId: string) {
    return prisma.category.findUnique({
      where: { id: categoryId },
      select: { id: true },
    });
  }

  public async createProductWithImages(data: CreateProductInput & { slug: string }) {
    return prisma.product.create({
      data: {
        name: data.name,
        slug: data.slug,
        summary: data.summary,
        description: data.description,
        price: data.price,
        stock: data.stock,
        categoryId: data.categoryId,
        isHidden: data.isHidden ?? false,
        productImages: {
          createMany: {
            data: data.images.map((img) => ({
              url: img.url,
              publicId: img.publicId,
              sortOrder: img.sortOrder,
            })),
          },
        },
      },
      select: productAdminSelect,
    });
  }

  public async findProducts(
    reqQuery: Record<string, any>,
    includeHidden = false,
  ) {
    const args = buildPrismaArgs(reqQuery, productQuery);
    const categoryValue = reqQuery?.filter?.category;

    const extraWhere: Prisma.ProductWhereInput = includeHidden
      ? {}
      : {
          isHidden: false,
          category: {
            isHidden: false,
          },
        };

    if (typeof categoryValue === "string" && categoryValue.trim()) {
      extraWhere.category = {
        ...(extraWhere.category as Prisma.CategoryWhereInput),
        slug: categoryValue.trim(),
      };
    }

    const finalWhere: Prisma.ProductWhereInput = args.where
      ? { AND: [args.where, extraWhere] }
      : extraWhere;

    const productImagesQuery = {
      where: { sortOrder: 0 },
      select: { url: true },
      take: 1,
    };

    if (args.select) {
      (args.select as any).productImages = productImagesQuery;
    } else {
      (args as any).include = {
        ...(args as any).include,
        productImages: productImagesQuery,
      };
    }

    const [totalItems, products] = await prisma.$transaction([
      prisma.product.count({ where: finalWhere }),
      prisma.product.findMany({
        ...args,
        where: finalWhere,
      }),
    ]);

    return {
      totalItems,
      products,
      limit: args.take ?? 20,
      skip: args.skip ?? 0,
    };
  }

  public findProductIdById(productId: string) {
    return prisma.product.findUnique({
      where: { id: productId },
      select: { id: true },
    });
  }

  public findProductIdBySlug(slug: string) {
    return prisma.product.findUnique({
      where: { slug },
      select: { id: true },
    });
  }

  public updateProduct(productId: string, data: UpdateProductInput & { slug?: string }) {
    return prisma.product.update({
      where: { id: productId },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.slug !== undefined && { slug: data.slug }),
        ...(data.description !== undefined && {
          description: data.description,
        }),
        ...(data.summary !== undefined && { summary: data.summary }),
        ...(data.price !== undefined && { price: data.price }),
        ...(data.stock !== undefined && { stock: data.stock }),
        ...(data.isHidden !== undefined && { isHidden: data.isHidden }),
        ...(data.categoryId !== undefined && { categoryId: data.categoryId }),
        ...(data.images !== undefined && {
          productImages: {
            deleteMany: {},
            createMany: {
              data: data.images.map((img) => ({
                url: img.url,
                publicId: img.publicId,
                sortOrder: img.sortOrder,
              })),
            },
          },
        }),
      },
      select: productAdminSelect,
    });
  }

  public findProductImagesByProductId(productId: string) {
    return prisma.productImage.findMany({
      where: { productId },
      select: { id: true, publicId: true },
    });
  }

  public deleteProductImages(imageIds: string[]) {
    if (!imageIds.length) return Promise.resolve({ count: 0 });
    return prisma.productImage.deleteMany({
      where: { id: { in: imageIds } },
    });
  }

  public deleteProduct(productId: string) {
    return prisma.product.delete({ where: { id: productId } });
  }

  public findProductDetailsById(productId: string) {
    return prisma.product.findFirst({
      where: {
        id: productId,
      },
      select: { ...productDetailsSelect, isHidden: true },
    });
  }

  public findProductDetailsBySlug(slug: string) {
    return prisma.product.findFirst({
      where: {
        slug,
        isHidden: false,
        category: { isHidden: false },
      },
      select: productDetailsSelect,
    });
  }
}

// ─── Used by the order module (stock) ────────────────────────────────────────

type Db = Prisma.TransactionClient | PrismaClient;

/**
 * Takes `quantity` units if the product is visible and has enough stock.
 * Returns `false` when nothing was taken.
 */
export async function takeStock(
  productId: string,
  quantity: number,
  db: Db = prisma,
): Promise<boolean> {
  const { count } = await db.product.updateMany({
    where: { id: productId, isHidden: false, stock: { gte: quantity } },
    data: {
      stock: { decrement: quantity },
      soldQuantity: { increment: quantity },
    },
  });
  return count === 1;
}

/** Gives stock back, in the order given. */
export async function returnStock(
  items: { productId: string; quantity: number }[],
  db: Db = prisma,
): Promise<void> {
  for (const item of items) {
    await db.product.updateMany({
      where: { id: item.productId },
      data: {
        stock: { increment: item.quantity },
        soldQuantity: { decrement: item.quantity },
      },
    });
  }
}
