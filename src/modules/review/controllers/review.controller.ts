import { Request, Response } from "express";
import { catchAsync } from "../../../middlewares/catchAsync";
import { AuthRequest } from "../../../shared/types/auth.types";
import { ReviewService } from "../services/review.service";
import {
  createReviewSchema,
  deleteReviewSchema,
  updateReviewSchema,
  getProductReviewsSchema,
} from "../validators/review.validator";
import {
  toPaginatedProductReviewsResponse,
  toPaginatedUserReviewsResponse,
} from "../dtos/review.dto";

export class ReviewController {
  constructor(private readonly reviewService: ReviewService) {}

  public getProductReviews = catchAsync(async (req: Request, res: Response) => {
    const validatedData = getProductReviewsSchema.parse({ params: req.params });
    const { productSlug } = validatedData.params;

    const result = await this.reviewService.getProductReviews(
      productSlug,
      req.query,
    );
    const { pagination, reviews } = toPaginatedProductReviewsResponse(result);

    res.status(200).json({
      status: "success",
      results: result.reviews.length,
      pagination,
      data: { reviews },
    });
  });

  public createReview = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = createReviewSchema.parse({
      params: req.params,
      body: req.body,
    });

    const review = await this.reviewService.createReview({
      productSlug: validatedData.params.productSlug,
      userId: req.user.id,
      data: validatedData.body,
    });

    res.status(201).json({
      status: "success",
      data: { review },
    });
  });

  public updateReview = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = updateReviewSchema.parse({
      params: req.params,
      body: req.body,
    });

    const updatedReview = await this.reviewService.updateReview({
      reviewId: validatedData.params.reviewId,
      actor: {
        id: req.user.id,
        role: req.user.role,
      },
      data: validatedData.body,
    });

    res.status(200).json({
      status: "success",
      data: { review: updatedReview },
    });
  });

  public deleteReview = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = deleteReviewSchema.parse({ params: req.params });

    await this.reviewService.deleteReview({
      reviewId: validatedData.params.reviewId,
      actor: {
        id: req.user.id,
        role: req.user.role,
      },
    });

    res.status(204).send();
  });

  public getUserReviewsOnProducts = catchAsync(
    async (req: AuthRequest, res: Response) => {
      const result = await this.reviewService.getUserReviewsOnProducts(
        req.user.id,
        req.query,
      );
      const { pagination, reviews } = toPaginatedUserReviewsResponse(result);

      res.status(200).json({
        status: "success",
        results: result.reviews.length,
        pagination,
        data: { reviews },
      });
    },
  );
}
