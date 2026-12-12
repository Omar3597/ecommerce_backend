# Flow: Place order

`POST /orders`, as implemented by `PlaceOrder` ([SPEC-001](../specs/001-order-module-refactor.md)).

## 1. Data flow

One path from request to response. Arrows carry data; each step lists the errors it can raise.
Any error stops the flow, and the router maps its code to an HTTP status (spec section 6).

```mermaid
flowchart TD
    req(["Client: POST /orders"])

    validate["<b>HTTP adapter</b><br/>auth, rate limit, validate body<br/><i>400 · 401</i>"]

    read["<b>Read</b> (no transaction)<br/>cart.findCartForCheckout<br/>address.findAddressSnapshot<br/><i>CART_EMPTY · ADDRESS_NOT_FOUND</i>"]

    check["<b>Domain</b> (pure)<br/>check lines, totals, expiresAt<br/><i>PRODUCT_UNAVAILABLE · INSUFFICIENT_STOCK</i>"]

    subgraph tx["Transaction: writes only"]
        direction TB
        claim["<b>Claim cart lines</b><br/>cart.deleteExactCartItems<br/><i>CART_CHANGED</i>"]
        stock["<b>Take stock</b>, sorted by productId<br/>product.takeStock<br/><i>STOCK_CHANGED</i>"]
        create["<b>Create order</b><br/>order + items + snapshots<br/>status PENDING"]
        claim --> stock --> create
    end

    publish["<b>After commit</b><br/>log, publish ORDER.CREATED<br/><i>failure logged, not returned</i>"]

    res(["201: id, status, total, createdAt"])

    req -->|"token, addressId"| validate
    validate -->|"userId, addressId"| read
    read -->|"cart lines + products, address"| check
    check -->|"lines, address, totals, expiresAt"| claim
    create -->|"placed order"| publish
    publish --> res
```

The order adapter writes only the order tables. Cart, address and product are reached through the
functions those modules export (spec section 3).

## 2. Sequence and failure points

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant H as HTTP adapter
    participant U as PlaceOrder
    participant R as OrderRepository
    participant W as OrderUnitOfWork
    participant E as OrderEventPublisher

    C->>H: POST /orders (addressId)
    break invalid body
        H-->>C: 400
    end
    H->>U: execute(userId, addressId)

    Note over U,R: Reads, no transaction. Advisory only.
    U->>R: findCheckoutCart(userId)
    R-->>U: cart, lines, products
    break cart missing or empty
        U-->>H: CART_EMPTY
    end

    U->>R: findAddress(userId, addressId)
    R-->>U: address
    break not found or not the user's
        U-->>H: ADDRESS_NOT_FOUND
    end

    Note over U: domain: check lines, calculate totals
    break hidden product or not enough stock
        U-->>H: PRODUCT_UNAVAILABLE / INSUFFICIENT_STOCK
    end

    rect rgba(128, 128, 128, 0.12)
        Note over U,W: repository.transaction(): writes only. Any error rolls back.

        U->>W: claimCartLines(cartId, lines)
        W-->>U: deleted count
        break count differs from lines read
            U-->>H: CART_CHANGED
        end

        loop each line, sorted by productId
            U->>W: decrementStock(productId, quantity)
            W-->>U: true or false
            break false
                U-->>H: STOCK_CHANGED
            end
        end

        U->>W: createOrder(newOrder)
        W-->>U: placed order
    end

    Note over U,W: Commit

    U->>E: orderCreated(orderId)
    Note over U,E: A publish failure is logged and does not fail the request
    U-->>H: placed order
    H-->>C: 201
```

`ADDRESS_NOT_FOUND` → 404; every other code here → 409.

The reads are advisory: claiming the exact lines and the conditional stock decrement re-check what
matters inside the transaction. Product name, summary and price are not re-checked; the order keeps
the values read before the transaction.

## 3. Data at each boundary

| Boundary              | Data |
| --------------------- | ---- |
| Request body          | `addressId` |
| Auth context          | `userId` |
| Cart read             | `cartId`, lines: `itemId`, `quantity`, product: `id`, `name`, `summary`, `price`, `stock`, `isHidden` |
| Address read          | `fullName`, `phone`, `city`, `street`, `building` |
| Calculated            | `subtotal`, `shippingFee` (0), `total`, `expiresAt` (clock + 10 minutes) |
| Event                 | `orderId` |
| Response `data.order` | `id`, `status`, `total`, `createdAt` |

## 4. Differences from the old code

| Step          | Before                                  | Now |
| ------------- | --------------------------------------- | --- |
| Cart lines    | Cleared last, deleted count ignored     | Claimed before stock changes, count checked |
| Stock         | Updated in cart order                   | Updated in `productId` order |
| Writes        | Order, then items, then stock           | Stock first, then the order in one nested write |
| Transaction   | Wrapped every read and write            | Writes only; reads and validation run before it |
| Other modules | Order queried their tables directly     | Through functions those modules export |
| Event         | Emitted inside the transaction          | Published after commit |
| Errors        | `AppError` thrown from the service      | `OrderError` with a code, mapped to a status in the HTTP adapter |
