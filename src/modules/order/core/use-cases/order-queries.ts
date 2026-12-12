import type { OrderDetails } from "@/modules/order/core/domain/order";
import { OrderError } from "@/modules/order/core/domain/order.errors";
import type { OrderRepository } from "@/modules/order/core/ports";

export class OrderQueries {
  constructor(private readonly repository: OrderRepository) {}

  /** The user's orders, newest first. */
  list(userId: string): Promise<OrderDetails[]> {
    return this.repository.listForUser(userId);
  }

  /** Another user's order is reported as not found. */
  async get(userId: string, orderId: string): Promise<OrderDetails> {
    const order = await this.repository.findForUser(userId, orderId);
    if (!order) {
      throw new OrderError("ORDER_NOT_FOUND", "Order not found");
    }
    return order;
  }
}
