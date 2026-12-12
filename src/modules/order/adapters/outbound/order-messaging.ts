import type { Queue } from "bullmq";
import { EventBus, type IEventBus } from "@/infra/event-bus";
import { EVENT_NAMES } from "@/events";
import type { OrderCreatedPayload } from "@/events/event.types";
import { JOB_NAMES } from "@/infra/queue";
import type { CancelledOrder } from "@/modules/order/core/domain/order";
import type {
  OrderEventPublisher,
  OrderNotifier,
} from "@/modules/order/core/ports";

export class EventBusOrderPublisher implements OrderEventPublisher {
  constructor(private readonly bus: IEventBus = EventBus.getInstance()) {}

  async orderCreated(orderId: string): Promise<void> {
    this.bus.emit<OrderCreatedPayload>(EVENT_NAMES.ORDER.CREATED, { orderId });
  }
}

export class EmailQueueOrderNotifier implements OrderNotifier {
  constructor(private readonly emailQueue: Queue) {}

  async orderCancelled(order: CancelledOrder): Promise<void> {
    await this.emailQueue.add(JOB_NAMES.EMAIL.ORDER_CANCELLED, {
      orderId: order.id,
      userId: order.userId,
      email: order.email,
      name: order.name,
    });
  }
}
