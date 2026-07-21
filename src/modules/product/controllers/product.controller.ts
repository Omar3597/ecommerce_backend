import { Request, Response } from "express";
import { ProductService } from "../services/product.service";
import { catchAsync } from "../../../middlewares/catchAsync";
import {
  createProductSchema,
  deleteImageSchema,
  deleteProductSchema,
  getProductSchema,
  getPublicProductSchema,
  updateProductSchema,
  uploadImagesSchema,
} from "../validators/product.validator";
import {
  toPaginatedAdminResponse,
  toPaginatedPublicResponse,
  toPublicProductDetails,
} from "../dtos/product.dto";
import { getConfig } from "../../../config/env";
import { AuthRequest } from "../../../shared/types/auth.types";

const config = getConfig();

export class ProductController {
  constructor(private readonly productService: ProductService) {}

  public createProduct = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = createProductSchema.parse(req);

    const product = await this.productService.createProduct(
      validatedData.body,
      { userId: req.user.id, role: req.user.role },
    );

    res.status(201).json({
      status: "success",
      data: { product },
    });
  });

  public getAllProducts = catchAsync(async (req: Request, res: Response) => {
    const result = await this.productService.getPublicProducts(req.query);
    const { pagination, products } = toPaginatedPublicResponse(
      result,
      config.MAX_CART_QUANTITY,
    );

    res.status(200).json({
      status: "success",
      results: result.products.length,
      pagination,
      data: { products },
    });
  });

  public getAllProductsAdmin = catchAsync(
    async (req: Request, res: Response) => {
      const result = await this.productService.getAdminProducts(req.query);
      const { pagination, products } = toPaginatedAdminResponse(result);

      res.status(200).json({
        status: "success",
        results: result.products.length,
        pagination,
        data: { products },
      });
    },
  );

  public updateProduct = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = updateProductSchema.parse(req);
    const { productId } = validatedData.params;

    const product = await this.productService.updateProduct(
      productId,
      validatedData.body,
      {
        userId: req.user.id,
        role: req.user.role,
      },
    );

    res.status(200).json({
      status: "success",
      data: { product },
    });
  });

  public deleteProduct = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = deleteProductSchema.parse(req);
    const { productId } = validatedData.params;

    await this.productService.deleteProduct(productId, {
      userId: req.user.id,
      role: req.user.role,
    });

    res.status(204).send();
  });

  public getOneProduct = catchAsync(async (req: Request, res: Response) => {
    const validatedData = getPublicProductSchema.parse(req);
    const { slug } = validatedData.params;

    const product = await this.productService.getPublicProductBySlug(slug);
    const publicProduct = toPublicProductDetails(
      product,
      config.MAX_CART_QUANTITY,
    );

    res.status(200).json({
      status: "success",
      data: { product: publicProduct },
    });
  });

  public getOneProductAdmin = catchAsync(
    async (req: Request, res: Response) => {
      const validatedData = getProductSchema.parse(req);
      const { productId } = validatedData.params;

      const product = await this.productService.getAdminProductById(productId);

      res.status(200).json({
        status: "success",
        data: { product },
      });
    },
  );

  public uploadImages = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = uploadImagesSchema.parse(req);
    const files = validatedData.files as Express.Multer.File[];
    const buffers = files.map((f) => f.buffer);

    const results = await this.productService.uploadImages(buffers, {
      userId: req.user.id,
      role: req.user.role,
    });

    res.status(200).json({
      status: "success",
      results: results.length,
      data: {
        images: results,
      },
    });
  });

  public deleteImage = catchAsync(async (req: AuthRequest, res: Response) => {
    const validatedData = deleteImageSchema.parse(req);
    const { publicId } = validatedData.params;

    await this.productService.deleteImage(publicId, {
      userId: req.user.id,
      role: req.user.role,
    });

    res.status(204).send();
  });
}
