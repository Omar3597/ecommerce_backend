# SPEC-001: Order module refactor

**Status:** Draft, revision 2, awaiting review
**Scope:** `src/modules/order/` and the order tests

## 1. Problem

The order module has correctness bugs around concurrency and transaction boundaries. Its layered
structure also hides the main business operation (placing an order) inside a generic service, and the
business rules can only be tested against a database.

## 2. Goals and non-goals

Goals:

- Move the module to a hexagonal structure: a **core** (domain, ports, use cases) and **adapters**.
- Make placing an order its own use case.
- Fix the defects in section 6.
- Unit-test the core with fake adapters, without a database.

Non-goals:

- Changing any other module, worker, subscriber, the app router or the global error handler, except
  adding the functions listed in section 4.4.
- Database migrations.
- New features (pagination, user cancellation).

## 3. Constraints

- `index.ts` keeps the same public surface, so no caller outside the module changes:
  - `orderRouter`
  - `OrderExpirationService`: `new (emailQueue, …)`, `handleExpiredOrder({ orderId })`
  - `ShippingSimulatorService`: `new ()`, `simulate()`
- Routes, rate limiters, the nested `/:orderId/payment` router, event names and job payloads stay the same.
- Success response bodies stay the same.
- For this module only, this structure replaces the layered layout described in `CLAUDE.md`.

## 4. Target structure

```
src/modules/order/
  index.ts                          public surface (same exports as today)
  order.module.ts                   composition root: builds the object graph once
  core/
    domain/
      order.ts                      domain types and pure rules
      order.errors.ts               OrderError and its codes
    ports.ts                        every outbound port, in one file
    use-cases/
      place-order.ts                PlaceOrder
      order-lifecycle.ts            ExpireOrder, AdvanceShipping
      order-queries.ts              OrderQueries (list, get by id)
  adapters/
    inbound/
      http/
        order.routes.ts             routes, error translator
        order.controller.ts
        order.contract.ts           request schemas, response DTOs, error code → HTTP status
      order.jobs.ts                 OrderExpirationService, ShippingSimulatorService
    outbound/
      prisma-order.repository.ts    implements OrderRepository and OrderUnitOfWork
      order-messaging.ts            EventBus publisher, BullMQ email notifier
```

14 files. A file holds everything for one concern; small related classes share a file.

### 4.1 Dependency rule

- `core/` imports only from `core/`. No Express, Prisma, BullMQ, `EventBus`, `AppError`, logger or
  config imports.
- `adapters/` depend on `core/`. The core never imports an adapter.
- `order.module.ts` is the only file that knows every concrete class.
- Inbound adapters call use case classes directly. There are no inbound port interfaces: each use case
  has one caller, so an interface in front of it adds nothing.

### 4.2 Domain (`core/domain/`)

`order.ts` holds plain types and pure functions. No I/O.

- Types: `OrderStatus`, `CheckoutCart`, `CheckoutLine`, `AddressSnapshot`, `OrderTotals`, `NewOrder`,
  `PlacedOrder`, `OrderDetails`, `CancelledOrder`.
- Rules: check that the cart is not empty, check each line (product visible, enough stock), calculate
  totals, compute `expiresAt` (10 minutes), compute the delivery threshold (3 days), sort lines by
  `productId`.

The adapters map Prisma rows to these types. The core never sees a Prisma payload type.

`order.errors.ts` holds one error class with a code, instead of a class per error:

```ts
type OrderErrorCode =
  | "CART_EMPTY" | "ADDRESS_NOT_FOUND" | "PRODUCT_UNAVAILABLE" | "INSUFFICIENT_STOCK"
  | "CART_CHANGED" | "STOCK_CHANGED" | "ORDER_NOT_FOUND";

class OrderError extends Error { constructor(readonly code: OrderErrorCode, message: string) }
```

The core knows no HTTP status codes. The HTTP adapter maps codes to statuses (section 7).

### 4.3 Ports (`core/ports.ts`)

All outbound ports live in this one file:

```ts
interface OrderRepository {
  transaction<T>(work: (uow: OrderUnitOfWork) => Promise<T>): Promise<T>;
  findCheckoutCart(userId: string): Promise<CheckoutCart | null>;            // outside tx
  findAddress(userId: string, addressId: string): Promise<AddressSnapshot | null>; // outside tx
  listForUser(userId: string): Promise<OrderDetails[]>;
  findForUser(userId: string, orderId: string): Promise<OrderDetails | null>;
  markPaidAsShipped(): Promise<number>;
  markShippedAsDelivered(createdBefore: Date): Promise<number>;
}

interface OrderUnitOfWork {            // only reachable inside transaction(): writes only
  claimCartLines(cartId: string, lines: CheckoutLine[]): Promise<number>;
  decrementStock(productId: string, quantity: number): Promise<boolean>;
  createOrder(order: NewOrder): Promise<PlacedOrder>;
  cancelIfPending(orderId: string): Promise<CancelledOrder | null>;
  restoreStock(lines: { productId: string; quantity: number }[]): Promise<void>;
}

interface OrderEventPublisher { orderCreated(orderId: string): Promise<void> }
interface OrderNotifier { orderCancelled(order: CancelledOrder): Promise<void> }
interface OrderLogger { info(obj: object, msg: string): void; error(obj: object, msg: string): void }
type Clock = () => Date;
```

Signatures are indicative; the exact types are settled during implementation.

- One repository port for the whole module. Writes that must share a transaction are only reachable
  through `OrderUnitOfWork`, so a use case cannot run them outside one by mistake. Reads live on
  `OrderRepository` and run outside the transaction.

### 4.4 Other modules' tables

The order adapters query only the order module's own tables (`orders`, `order_items`,
`order_address_snapshots`, `ordered_product_snapshot`). Anything else goes through a function the owning
module adds to its repository and exports from its `index.ts`. Each one takes an optional
`db: Prisma.TransactionClient | PrismaClient` so it can join the order transaction.

| Module  | Function | Used by |
| ------- | -------- | ------- |
| cart    | `findCartForCheckout(userId, db?)` | `findCheckoutCart` |
| cart    | `deleteExactCartItems(cartId, items, db?)` | `claimCartLines` |
| address | `findAddressSnapshot(addressId, userId, db?)` | `findAddress` |
| product | `takeStock(productId, quantity, db?)` | `decrementStock` |
| product | `returnStock(items, db?)` | `restoreStock` (replaces `ProductService.restoreStock`) |
| user    | `findUserContact(userId, db?)` | the cancellation email notifier |

These functions are added at the end of each repository file; the rest of those modules is unchanged.
- `OrderLogger` is satisfied by the pino child logger as is. `Clock` makes expiry and delivery times
  testable.

## 5. Use cases

### 5.1 PlaceOrder (`place-order.ts`)

Input: `userId`, `addressId`.

Before the transaction (reads and validation, no locks held):

1. `findCheckoutCart`. Missing or empty → `CART_EMPTY`.
2. `findAddress` (scoped to the user) → `ADDRESS_NOT_FOUND` if null.
3. Domain: check every line and calculate totals → `PRODUCT_UNAVAILABLE` or `INSUFFICIENT_STOCK`.
   Compute `expiresAt` from the clock.

Inside `repository.transaction(uow => …)`, writes only:

4. `claimCartLines`: delete exactly the line ids read, matching their quantities. Count differs from the
   number read (concurrent checkout, or the cart was edited after step 1) → `CART_CHANGED`, roll back.
5. `decrementStock` per line, **sorted by `productId`**. Any `false` → `STOCK_CHANGED`.
6. `createOrder`: order, address snapshot, items and product snapshots in one nested write (`PENDING`).

After commit:

7. Log "Order created" and call `orderCreated(orderId)`. A publish error is logged and the use case
   still returns the order, because the order exists.

The reads in steps 1–3 are advisory. Correctness rests on the writes: step 4 proves the cart lines are
unchanged, and step 5 re-checks visibility and stock atomically. What is not re-checked is the product's
name, summary and price: a change between step 1 and step 6 is not seen, and the order snapshots the
values read in step 1.

Step 5 is a deliberate exception to "no queries inside loops": each line needs its own atomic condition.

### 5.2 ExpireOrder (`order-lifecycle.ts`)

Input: `orderId`. Safe to run more than once.

1. In a transaction, `cancelIfPending` (`updateMany` on `PENDING → CANCELLED`, then read the order's
   items). Null → stop.
2. In the same transaction, `restoreStock` with lines sorted by `productId`.
3. After commit, `orderCancelled(...)`. The notifier looks up the user's name and email here, outside
   the transaction, then queues the email. A failure is logged (decision 3).

### 5.3 AdvanceShipping (`order-lifecycle.ts`)

1. `markShippedAsDelivered(threshold)`: `SHIPPED` orders created before now − 3 days.
2. Then `markPaidAsShipped()`.
3. Log both counts. Errors propagate to the caller.

### 5.4 OrderQueries (`order-queries.ts`)

`list(userId)`, newest first, and `get(userId, orderId)` → `ORDER_NOT_FOUND` if null. Ownership stays
inside the query, so another user's order is a 404.

## 6. Defects to fix

| ID  | Defect                                                                    | Where                                      | Fixed by |
| --- | ------------------------------------------------------------------------- | ------------------------------------------ | -------- |
| D1  | Concurrent requests can create two orders from one cart                   | `repositories/order.repo.ts:203`           | 5.1 step 4 |
| D2  | `ORDER.CREATED` is emitted before commit                                  | `services/order.service.ts:95`             | 5.1 step 7 |
| D3  | Unordered stock updates can deadlock                                      | `services/order.service.ts:162`            | 5.1 step 5, 5.2 step 2 |
| D4  | Cancellation email is enqueued inside the transaction                     | `services/orderExpiration.service.ts:47`   | 5.2 step 3 |
| D5  | `update` throws on no match, so `if (updated)` never guards anything      | `services/orderExpiration.service.ts:27`   | 5.2 step 1 |
| D6  | Shipping job swallows errors and looks successful                         | `services/shippingSimulator.service.ts:13` | 5.3 |
| D7  | An old paid order can go `PAID → SHIPPED → DELIVERED` in one run          | `services/shippingSimulator.service.ts:10` | 5.3 order |

Code quality, fixed by the restructure:

- `tx: any` in the service, and types duplicated between service and repo.
- Select typed as `Prisma.OrderSelect` instead of `satisfies`, which loses the payload type.
- Expiration and shipping services call Prisma directly.
- One query per item to create product snapshots (replaced by one nested create).
- No DTOs.

## 7. Errors and HTTP statuses

The HTTP adapter owns the mapping, in `order.contract.ts`, as a `Record<OrderErrorCode, number>`. The
compiler then rejects a new code that has no status.

An error middleware registered on `orderRouter` after the routes turns an `OrderError` into an
`AppError` with the mapped status and the same message, and passes it on with `next`. Any other error,
including those from the nested payment router, passes through unchanged. The global error handler does
not change.

| Code                  | Now  | After phase 4 |
| --------------------- | ---- | ------------- |
| `CART_EMPTY`          | 404  | 409 |
| `PRODUCT_UNAVAILABLE` | 404  | 409 |
| `INSUFFICIENT_STOCK`  | 400  | 409 |
| `STOCK_CHANGED`       | 409  | 409 |
| `CART_CHANGED`        | none (duplicate order possible) | 409 |
| `ADDRESS_NOT_FOUND`   | 404  | 404 |
| `ORDER_NOT_FOUND`     | 404  | 404 |

Phase 2 ships the table with today's values, and phase 4 changes three rows. Messages keep today's text.

## 8. Tests

Integration (`test/integration/order.test.ts`):

- `POST /orders`: success with its side effects (stock, sold quantity, cart cleared, snapshots),
  400, 401, another user's address, empty cart, hidden product, not enough stock.
- `GET /orders` and `GET /orders/:orderId`: success, 400, 401, another user's order.
- Expiration: pending order cancelled and stock restored; non-pending untouched; second run does nothing.
- Shipping: each transition.
- With D1: two parallel requests create exactly one order and decrement stock once.

Unit (`test/unit/order/`), with an in-memory `OrderRepository` and fake publisher, notifier and clock:

- Domain rules in `order.ts`.
- `PlaceOrder`: each error code, stock updated in `productId` order, nothing published when the
  transaction fails.
- `ExpireOrder`: second run does nothing, nothing notified when the transaction fails.

## 9. Delivery phases

Each phase is one or more commits. Behaviour changes are marked in the commit message.

0. Commit the current uncommitted work.
1. Add integration tests that pin current behaviour (without asserting the defects).
2. Restructure into section 4 with no behaviour change. Phase 1 tests pass unmodified.
3. Fix D1 to D7, one commit each, with tests.
4. Change the three status codes in section 7.

Done when:

- `npx tsc --noEmit` and `npm test` pass.
- No `any` in the module.
- `core/` imports nothing outside `core/`: inside `src/modules/order/core`, a search for
  `from "express"`, `@prisma` and `bullmq` finds nothing, and every `@/` import starts with
  `@/modules/order/core/`.
- Nothing outside `src/modules/order/`, `test/` and `docs/` changed, except the section 4.4 functions.
- The order adapters query no table outside the order module.

## 10. Deferred (outside this spec)

Not verified, because the code outside the module has not been read:

- Whether a user can still pay for an order after it expires.
- Whether `restoreStock` also reverses `soldQuantity`.
- Whether money is a `Decimal` in the schema. If it is, today's responses serialize prices as strings,
  and the domain types and DTOs must keep that.

Known limits:

- If publishing `ORDER.CREATED` fails and that event is what schedules expiry, the order stays `PENDING`
  and holds stock. A periodic sweep of expired orders would fix it.
- Delivery is timed from `createdAt`; timing it from shipment needs a `shippedAt` column.
- Order listing has no pagination.

## 11. Decisions to confirm

| #   | Question | Proposal |
| --- | -------- | -------- |
| 1   | Structure in section 4? | Accept |
| 2   | Status code changes in section 7? Clients that check these codes would be affected. | Accept, in phase 4 |
| 3   | After D4, a failed enqueue loses the cancellation email (today it rolls back the cancellation and retries). | Accept and log the failure |
| 4   | Allow read-only access to `prisma/schema.prisma`, `test/utils/testHelpers.ts` and existing order tests? Needed to implement phases 1 to 3. | Allow |
