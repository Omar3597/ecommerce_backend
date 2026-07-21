import { Prisma } from "@prisma/client";
import AppError from "../../../shared/errors/appError";
import {
  CreateReviewInput,
  UpdateReviewInput,
} from "../validators/review.validator";
import { Actor, ReviewPolicy } from "../utils/review.policy";
import { ReviewRepo } from "../repositories/review.repo";
import baseLogger from "../../../config/logger";

export class ReviewService {
  private logger = baseLogger.child({ module: "review" });

  constructor(private readonly reviewRepo: ReviewRepo = new ReviewRepo()) {}

  async createReview({
    productSlug,
    userId,
    data,
  }: {
    productSlug: string;
    userId: string;
    data: CreateReviewInput;
  }) {
    const product = await this.reviewRepo.findVisibleProductBySlug(productSlug);

    if (!product) {
      throw new AppError(404, "Product is not found");
    }

    const reviewableProduct = await this.reviewRepo.findReviewableProduct(
      product.id,
      userId,
    );

    if (!reviewableProduct) {
      throw new AppError(
        403,
        "You can only review products you have purchased before",
      );
    }

    return this.reviewRepo.runInTransaction(async (tx) => {
      const review = await this.reviewRepo.createReview(tx, {
        productId: product.id,
        userId,
        data,
      });

      await this.updateProductRating(product.id, tx);

      this.logger.info(
        {
          action: "CREATE_REVIEW",
          userId,
          entityId: review.id,
        },
        "Review created",
      );

      return review;
    });
  }

  async getProductReviews(productSlug: string, query: Record<string, any>) {
    const product = await this.reviewRepo.findVisibleProductBySlug(productSlug);

    if (!product) {
      throw new AppError(404, "Product is not found");
    }

    return this.reviewRepo.findProductReviews(product.id, query);
  }

  async getUserReviewsOnProducts(userId: string, query: Record<string, any>) {
    return this.reviewRepo.findUserReviewsOnProducts(userId, query);
  }

  async updateReview({
    reviewId,
    actor,
    data,
  }: {
    reviewId: string;
    actor: Actor;
    data: UpdateReviewInput;
  }) {
    return this.reviewRepo.runInTransaction(async (tx) => {
      const review = await this.getReviewWithVisibleProductOrThrow(
        reviewId,
        tx,
      );
      ReviewPolicy.assertCanUpdate(actor, review);

      const updatedReview = await this.reviewRepo.updateReview(
        tx,
        review.id,
        data,
      );

      await this.updateProductRating(review.productId, tx);

      return updatedReview;
    });
  }

  async deleteReview({ reviewId, actor }: { reviewId: string; actor: Actor }) {
    await this.reviewRepo.runInTransaction(async (tx) => {
      const review = await this.getReviewWithVisibleProductOrThrow(
        reviewId,
        tx,
      );
      ReviewPolicy.assertCanDelete(actor, review);

      await this.reviewRepo.deleteReview(tx, review.id);

      await this.updateProductRating(review.productId, tx);

      this.logger.warn(
        {
          action: "DELETE_REVIEW",
          userId: actor.id,
          role: actor.role,
          entityId: review.id,
        },
        "Review deleted",
      );
    });
  }

  private async updateProductRating(
    productId: string,
    tx: Prisma.TransactionClient,
  ) {
    const stats = await this.reviewRepo.aggregateReviewStats(tx, productId);

    await this.reviewRepo.updateProductRating(
      tx,
      productId,
      stats._avg.rating ?? 0,
      stats._count.rating ?? 0,
    );
  }

  private async getReviewWithVisibleProductOrThrow(
    reviewId: string,
    tx: Prisma.TransactionClient,
  ) {
    const review = await this.reviewRepo.findReviewWithProductById(
      reviewId,
      tx,
    );

    if (!review) {
      throw new AppError(404, "Review is not found");
    }

    if (!review.product || review.product.isHidden) {
      throw new AppError(404, "Product is not found");
    }

    return review;
  }
}
