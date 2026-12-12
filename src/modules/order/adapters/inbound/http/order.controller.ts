import { Response } from "express";
import { catchAsync } from "@/middlewares/catchAsync";
import { AuthRequest } from "@/shared/types/auth.types";
import type { PlaceOrder } from "@/modules/order/core/use-cases/place-order";
import type { OrderQueries } from "@/modules/order/core/use-cases/order-queries";
import {
  createOrderSchema,
  getOrderByIdSchema,
  toOrderDto,
  toPlacedOrderDto,
} from "./order.contract";

export class OrderController {
  constructor(
    private readonly placeOrder: PlaceOrder,
    private readonly queries: OrderQueries,
  ) {}

  public getAllOrders = catchAsync(async (req: AuthRequest, res: Response) => {
    const orders = await this.queries.list(req.user.id);

    res.status(200).json({
      status: "success",
      results: orders.length,
      data: { orders: orders.map(toOrderDto) },
    });
  });

  public getOrderById = catchAsync(async (req: AuthRequest, res: Response) => {
    const { params } = getOrderByIdSchema.parse(req);
    const order = await this.queries.get(req.user.id, params.orderId);

    res.status(200).json({
      status: "success",
      data: { order: toOrderDto(order) },
    });
  });

  public createOrderFromCart = catchAsync(
    async (req: AuthRequest, res: Response) => {
      const { body } = createOrderSchema.parse(req);
      const order = await this.placeOrder.execute({
        userId: req.user.id,
        addressId: body.addressId,
      });

      res.status(201).json({
        status: "success",
        data: { order: toPlacedOrderDto(order) },
      });
    },
  );
}
