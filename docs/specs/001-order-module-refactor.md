# SPEC-001: Order module refactor

**Status:** Implemented on `refactor/order-hexagonal`
**Scope:** `src/modules/order/`, its tests, and the small functions in section 3

The order module had concurrency and transaction bugs (section 5), and its business rules could only be
tested against a database. It is now hexagonal: a **core** (domain, ports, use cases) and **adapters**.
For this module only, this replaces the layered layout in `CLAUDE.md`.

The public surface did not change: `index.ts` still exports `orderRouter`, `OrderExpirationService`
(`handleExpiredOrder({ orderId })`) and `ShippingSimulatorService` (`simulate()`). Routes, rate limiters,
the nested `/:orderId/payment` router, event names, job payloads and success bodies are the same.

## 1. Structure

```
src/modules/order/
  index.ts                         public surface
  order.module.ts                  composition root: the only file that knows every concrete class
  core/
    domain/order.ts                types and pure rules (no I/O)
    domain/order.errors.ts         OrderError(code, message)
    ports.ts                       every outbound port
    use-cases/place-order.ts       PlaceOrder
    use-cases/order-lifecycle.ts   ExpireOrder, AdvanceShipping
    use-cases/order-queries.ts     OrderQueries (list, get)
  adapters/
    inbound/http/order.routes.ts       routes + OrderError → AppError middleware
    inbound/http/order.controller.ts   parse → one use case → DTO → JSend
    inbound/http/order.contract.ts     zod schemas, DTOs, code → HTTP status
    inbound/order.jobs.ts              OrderExpirationService, ShippingSimulatorService
    outbound/prisma-order.repository.ts
    outbound/order-messaging.ts        EventBus publisher, BullMQ email notifier
```

Rules:

- `core/` imports only from `core/`: no Express, Prisma, BullMQ, EventBus, `AppError`, logger or config.
- Adapters depend on the core, never the reverse.
- Inbound adapters call use case classes directly (one caller each, so no inbound port interfaces).

## 2. Ports (`core/ports.ts`)

```ts
interface OrderRepository {                       // reads, outside any transaction
  transaction<T>(work: (uow: OrderUnitOfWork) => Promise<T>): Promise<T>;
  findCheckoutCart(userId): Promise<CheckoutCart | null>;
  findAddress(userId, addressId): Promise<AddressSnapshot | null>;
  listForUser(userId): Promise<OrderDetails[]>;
  findForUser(userId, orderId): Promise<OrderDetails | null>;
  markPaidAsShipped(): Promise<number>;
  markShippedAsDelivered(createdBefore: Date): Promise<number>;
}

interface OrderUnitOfWork {                       // writes, only reachable inside transaction()
  claimCartLines(cartId, lines): Promise<number>;
  decrementStock(productId, quantity): Promise<boolean>;
  createOrder(order: NewOrder): Promise<PlacedOrder>;
  cancelIfPending(orderId): Promise<CancelledOrder | null>;
  restoreStock(lines: StockLine[]): Promise<void>;
}

interface OrderEventPublisher { orderCreated(orderId): Promise<void> }
interface OrderNotifier       { orderCancelled(order: CancelledOrder): Promise<void> }
interface OrderLogger         { info(obj, msg): void; error(obj, msg): void }
type Clock = () => Date;
```

Splitting reads and writes this way means a use case cannot run a write outside a transaction by mistake.

## 3. Other modules' tables

The order adapter touches only the order tables. Everything else goes through a function the owning
module added at the end of its repository and exports from its `index.ts`. Each takes an optional
`db` (transaction client or prisma).

| Module  | Function                                   | Used by             |
| ------- | ------------------------------------------ | ------------------- |
| cart    | `findCartForCheckout(userId, db?)`         | `findCheckoutCart`  |
| cart    | `deleteExactCartItems(cartId, items, db?)` | `claimCartLines`    |
| address | `findAddressSnapshot(addressId, userId, db?)` | `findAddress`    |
| product | `takeStock(productId, quantity, db?)`      | `decrementStock`    |
| product | `returnStock(items, db?)`                  | `restoreStock`      |
| user    | `findUserContact(userId, db?)`             | cancellation email  |

## 4. Use cases

**PlaceOrder** (`userId`, `addressId`). Full flow in [place-order.md](../flows/place-order.md).

1. Outside the transaction: load cart and address, check lines, calculate totals and `expiresAt`
   (+10 min). These reads are advisory.
2. Transaction, writes only: claim the exact cart lines (`CART_CHANGED` if the count differs), take stock
   per line sorted by `productId` (`STOCK_CHANGED` if a conditional decrement misses), create the order
   in one nested write.
3. After commit: log and publish `ORDER.CREATED`. A publish failure is logged; the request still returns 201.

Known gap: product name, summary and price are not re-checked inside the transaction; the order keeps
the values read in step 1.

**ExpireOrder** (`orderId`, idempotent). Transaction: `cancelIfPending` (`updateMany` PENDING → CANCELLED
+ count; null → stop), then `restoreStock` sorted by `productId`. After commit: notify. The notifier
looks up the user's contact and queues the email; a failure is logged and the email is lost.

**AdvanceShipping.** `markShippedAsDelivered(now − 3 days)`, then `markPaidAsShipped()`, so an order
moves at most one step per run. Errors propagate.

**OrderQueries.** `list` (newest first) and `get` (`ORDER_NOT_FOUND`). Ownership is in the query, so
another user's order is a 404.

## 5. Defects fixed

| ID  | Defect                                                       | Fix |
| --- | ------------------------------------------------------------ | --- |
| D1  | Two concurrent checkouts could create two orders from one cart | Claim exact cart lines, check the count |
| D2  | `ORDER.CREATED` emitted before commit                        | Publish after commit |
| D3  | Unordered stock updates could deadlock                       | Sort by `productId` |
| D4  | Cancellation email enqueued inside the transaction           | Notify after commit |
| D5  | `update` threw on no match, so the "already expired" guard never ran | `updateMany` + count |
| D6  | Shipping job swallowed errors                                | Errors propagate |
| D7  | An old paid order could go PAID → SHIPPED → DELIVERED in one run | Deliver before ship |

Also removed: `tx: any`, duplicated types, Prisma calls in the job services, one query per item for
product snapshots.

## 6. Errors

`OrderError` carries a code and no HTTP knowledge. `ORDER_ERROR_STATUS` in `order.contract.ts` is a
`Record<OrderErrorCode, number>`, so a new code without a status does not compile. An error middleware
on the order router turns an `OrderError` into an `AppError` with that status and the same message; any
other error (including from the payment router) passes through. The global handler is unchanged.

| Code                  | Status | Before |
| --------------------- | ------ | ------ |
| `CART_EMPTY`          | 409    | 404    |
| `PRODUCT_UNAVAILABLE` | 409    | 404    |
| `INSUFFICIENT_STOCK`  | 409    | 400    |
| `CART_CHANGED`        | 409    | (duplicate order) |
| `STOCK_CHANGED`       | 409    | 409    |
| `ADDRESS_NOT_FOUND`   | 404    | 404    |
| `ORDER_NOT_FOUND`     | 404    | 404    |

Messages kept their old text. Error handling across the app is weak in general; that is left to a
separate branch.

## 7. Tests

- `test/integration/order.test.ts`: every endpoint (success, 400, 401, other user's resource, each
  business rule), two parallel checkouts → one order, expiry (incl. two parallel runs), each shipping
  transition and one step per run.
- `test/unit/order/`: domain rules, `PlaceOrder` and lifecycle use cases against an in-memory store
  that logs call order (so "publish after commit" and "writes only in the transaction" are asserted),
  and the HTTP error path (each code → status and body, 500 for unexpected errors, production body).

## 8. Open items

- `OrderError` should extend `AppError` (deferred to the error-handling branch).
- The subscriber schedules expiry after 15 min but `expiresAt` is 10 min.
- If publishing `ORDER.CREATED` fails, nothing schedules expiry and the order holds stock. A periodic
  sweep of expired `PENDING` orders would fix it.
- Not verified (outside the module): whether an expired order can still be paid, and whether
  `returnStock` reverses `soldQuantity`.
- Delivery is timed from `createdAt` (a `shippedAt` column would fix it). No pagination on the list.
