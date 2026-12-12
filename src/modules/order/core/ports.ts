import type {
  AddressSnapshot,
  CancelledOrder,
  CheckoutCart,
  CheckoutLine,
  NewOrder,
  OrderDetails,
  PlacedOrder,
  StockLine,
} from "./domain/order";

/** Persistence for the whole module. */
export interface OrderRepository {
  /** Runs `work` in one database transaction; any throw rolls it back. */
  transaction<T>(work: (uow: OrderUnitOfWork) => Promise<T>): Promise<T>;
  /** Advisory read, outside any transaction. */
  findCheckoutCart(userId: string): Promise<CheckoutCart | null>;
  /** Advisory read, outside any transaction. */
  findAddress(userId: string, addressId: string): Promise<AddressSnapshot | null>;
  listForUser(userId: string): Promise<OrderDetails[]>;
  findForUser(userId: string, orderId: string): Promise<OrderDetails | null>;
  /** Returns the number of orders moved. */
  markPaidAsShipped(): Promise<number>;
  /** Returns the number of orders moved. */
  markShippedAsDelivered(createdBefore: Date): Promise<number>;
}

/**
 * Writes that must succeed together. Only reachable inside `transaction()`;
 * each one re-checks its own condition, so reads can stay outside.
 */
export interface OrderUnitOfWork {
  /**
   * Deletes exactly the given cart lines (same id and quantity). Returns how
   * many were deleted; fewer than given means the cart changed meanwhile.
   */
  claimCartLines(cartId: string, lines: CheckoutLine[]): Promise<number>;
  /** Conditional decrement; `false` when the product is hidden or short. */
  decrementStock(productId: string, quantity: number): Promise<boolean>;
  createOrder(order: NewOrder): Promise<PlacedOrder>;
  /** Cancels a PENDING order; `null` when it is missing or not pending. */
  cancelIfPending(orderId: string): Promise<CancelledOrder | null>;
  restoreStock(lines: StockLine[]): Promise<void>;
}

export interface OrderEventPublisher {
  orderCreated(orderId: string): Promise<void>;
}

export interface OrderNotifier {
  orderCancelled(order: CancelledOrder): Promise<void>;
}

export interface OrderLogger {
  info(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export type Clock = () => Date;
