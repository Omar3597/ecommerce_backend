import type { Queue } from "bullmq";
import baseLogger from "@/config/logger";
import { PlaceOrder } from "@/modules/order/core/use-cases/place-order";
import {
  AdvanceShipping,
  ExpireOrder,
} from "@/modules/order/core/use-cases/order-lifecycle";
import { OrderQueries } from "@/modules/order/core/use-cases/order-queries";
import { PrismaOrderRepository } from "@/modules/order/adapters/outbound/prisma-order.repository";
import {
  EmailQueueOrderNotifier,
  EventBusOrderPublisher,
} from "@/modules/order/adapters/outbound/order-messaging";
import { OrderController } from "@/modules/order/adapters/inbound/http/order.controller";
import { createOrderRouter } from "@/modules/order/adapters/inbound/http/order.routes";

// Composition root: the only place that knows every concrete class.

const logger = baseLogger.child({ module: "order" });
const repository = new PrismaOrderRepository();

export const orderRouter = createOrderRouter(
  new OrderController(
    new PlaceOrder(repository, new EventBusOrderPublisher(), logger),
    new OrderQueries(repository),
  ),
);

export function createExpireOrder(emailQueue: Queue): ExpireOrder {
  return new ExpireOrder(
    repository,
    new EmailQueueOrderNotifier(emailQueue),
    logger,
  );
}

export function createAdvanceShipping(): AdvanceShipping {
  return new AdvanceShipping(repository, logger);
}
