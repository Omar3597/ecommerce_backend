import AppError from "../../../shared/errors/appError";
import {
  CreateCategoryInput,
  UpdateCategoryInput,
} from "../validators/category.validator";
import { CategoryRepo } from "../repositories/category.repo";
import baseLogger from "../../../config/logger";
import { ICacheService } from "../../../infra/cache";
import { slugify, createUniqueSlug } from "../../../shared/utils/slug.util";

export class CategoryService {
  private logger = baseLogger.child({ module: "category" });

  constructor(
    private readonly categoryRepo: CategoryRepo,
    private readonly cacheAdapter: ICacheService,
  ) {}



  async createCategory(
    data: CreateCategoryInput,
    context: { userId: string; role: string },
  ) {
    const baseSlug = slugify(data.slug ?? data.name);

    if (!baseSlug) {
      throw new AppError(400, "Category slug cannot be empty");
    }

    const slug = await createUniqueSlug(baseSlug, async (s) => {
      const existing = await this.categoryRepo.findIdBySlug(s);
      return existing?.id;
    });

    const category = await this.categoryRepo.createCategory(
      data.name,
      slug,
      data.isHidden ?? false,
    );

    this.logger.info(
      {
        action: "CREATE_CATEGORY",
        userId: context.userId,
        role: context.role,
        entityId: category.id,
      },
      "Category created",
    );

    return category;
  }

  async getPublicCatigories() {
    return this.cacheAdapter.wrap(
      "categories:public",
      600, // 10 minutes
      () => this.categoryRepo.findAllCategories(false),
    );
  }

  async getAdminCategories() {
    return this.cacheAdapter.wrap(
      "categories:admin",
      600, // 10 minutes
      () => this.categoryRepo.findAllCategories(true),
    );
  }

  async getPublicCategoryBySlug(slug: string) {
    return this.cacheAdapter.wrap(
      `category:detail:${slug}`,
      600,
      async () => {
        const category = await this.categoryRepo.findCategoryBySlug(slug);

        if (!category) {
          throw new AppError(404, "Category is not found");
        }

        return category;
      }
    );
  }

  async getAdminCategoryById(categoryId: string) {
    const category = await this.categoryRepo.findCategoryById(categoryId);

    if (!category) {
      throw new AppError(404, "Category is not found");
    }

    return category;
  }

  async updateCategory(
    categoryId: string,
    data: UpdateCategoryInput,
    context: { userId: string; role: string },
  ) {
    const existingCategory =
      await this.categoryRepo.findCategoryForUpdate(categoryId);

    if (!existingCategory) {
      throw new AppError(404, "Category is not found");
    }

    let nextSlug: string | undefined;
    if (data.slug !== undefined || data.name !== undefined) {
      const baseSlug = slugify(data.slug ?? data.name ?? existingCategory.name);

      if (!baseSlug) {
        throw new AppError(400, "Category slug cannot be empty");
      }

      nextSlug = await createUniqueSlug(
        baseSlug,
        async (s) => {
          const existing = await this.categoryRepo.findIdBySlug(s);
          return existing?.id;
        },
        categoryId,
      );
    }

    const category = await this.categoryRepo.updateCategory(categoryId, {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.isHidden !== undefined && { isHidden: data.isHidden }),
      ...(nextSlug !== undefined && { slug: nextSlug }),
    });

    this.logger.info(
      {
        action: "UPDATE_CATEGORY",
        userId: context.userId,
        role: context.role,
        entityId: category.id,
      },
      "Admin updated category",
    );

    return category;
  }

  async deleteCategory(
    categoryId: string,
    context: { userId: string; role: string },
  ) {
    const category = await this.categoryRepo.findCategoryForDelete(categoryId);

    if (!category) {
      throw new AppError(404, "Category is not found");
    }

    await this.categoryRepo.deleteCategory(categoryId);

    this.logger.warn(
      {
        action: "DELETE_CATEGORY",
        userId: context.userId,
        role: context.role,
        entityId: categoryId,
      },
      "Category deleted",
    );
  }
}
