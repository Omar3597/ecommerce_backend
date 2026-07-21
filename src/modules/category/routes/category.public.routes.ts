import { Router } from "express";
import { CategoryController } from "../controllers/category.controller";
import { CategoryService } from "../services/category.service";
import { CategoryRepo } from "../repositories/category.repo";
import { cacheAdapter } from "../../../infra/cache";

const publicCategoryRouter = Router();

const categoryRepo = new CategoryRepo();
const categoryService = new CategoryService(categoryRepo , cacheAdapter);
const categoryController = new CategoryController(categoryService);

publicCategoryRouter.get("/", categoryController.getAllCategories);
publicCategoryRouter.get("/:slug", categoryController.getOneCategory);

export default publicCategoryRouter;
