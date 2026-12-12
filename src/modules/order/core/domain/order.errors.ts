export type OrderErrorCode =
  | "CART_EMPTY"
  | "ADDRESS_NOT_FOUND"
  | "PRODUCT_UNAVAILABLE"
  | "INSUFFICIENT_STOCK"
  | "CART_CHANGED"
  | "STOCK_CHANGED"
  | "ORDER_NOT_FOUND";

/**
 * Expected order failure. The core only knows the code; each inbound
 * adapter decides what the code means for its caller (e.g. an HTTP status).
 */
export class OrderError extends Error {
  constructor(
    public readonly code: OrderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OrderError";
  }
}
