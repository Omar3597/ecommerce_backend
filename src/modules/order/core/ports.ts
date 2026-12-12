import type {
  AddressSnapshot,
  CancelledOrder,
  CheckoutCart,
  NewOrder,
  OrderDetails,
  PlacedOrder,
  StockLine,
} from "./domain/order";

/** Persistence for the whole module. */
export interface OrderRepository {
  /** Runs `work` in one database transaction; any throw rolls it back. */
  transaction<T>(work: (uow: OrderUnitOfWork) => Promise<T>): Promise<T>;
  listForUser(userId: string): Promise<OrderDetails[]>;
  findForUser(userId: string, orderId: string): Promise<OrderDetails | null>;
  /** Returns the number of orders moved. */
  markPaidAsShipped(): Promise<number>;
  /** Returns the number of orders moved. */
  markShippedAsDelivered(createdBefore: Date): Promise<number>;
}

/** Writes that must share a transaction. Only reachable inside `transaction()`. */
export interface OrderUnitOfWork {
  findCheckoutCart(userId: string): Promise<CheckoutCart | null>;
  findAddress(userId: string, addressId: string): Promise<AddressSnapshot | null>;
  clearCart(cartId: string): Promise<void>;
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
