# Flow: Place order

`POST /orders`. This is the **proposed** flow from [SPEC-001](../specs/001-order-module-refactor.md),
not what the code does today. HTTP statuses shown are the values after phase 4.

## 1. Data flow

```mermaid
flowchart TD
    client([Client])

    subgraph inbound["Inbound adapter: HTTP"]
        p1["1. Authenticate, rate limit, validate"]
        map["Map OrderError code to HTTP status"]
    end

    subgraph core["Core: PlaceOrder"]
        subgraph tx["One database transaction"]
            p2["2. Load cart and address"]
            p3["3. Check lines, calculate totals<br/>(domain, no I/O)"]
            p4["4. Claim cart lines"]
            p5["5. Decrement stock<br/>(sorted by productId)"]
            p6["6. Create order"]
        end
        p7["7. Publish event<br/>(after commit)"]
    end

    cart[(Cart items)]
    address[(Address)]
    product[(Product)]
    order[(Order, items,<br/>snapshots)]
    outside[["Subscriber and queue<br/>(outside this module)"]]

    client -->|"addressId, token"| p1
    p1 -->|"userId, addressId"| p2
    cart -->|"lines with product data"| p2
    address -->|"address fields"| p2
    p2 -->|"lines, address"| p3
    p3 -->|"line ids, quantities"| p4
    p4 -->|"delete exactly those lines"| cart
    p4 --> p5
    p5 -->|"stock down, soldQuantity up"| product
    p5 --> p6
    p3 -->|"totals, address and product copies"| p6
    p6 -->|"PENDING, expiresAt"| order
    p6 -->|"placed order"| p7
    p7 -->|"orderId"| outside
    p7 -->|"201: id, status, total, createdAt"| client
    tx -. "OrderError" .-> map
    map -. "4xx" .-> client
```

The database boxes are reached through the outbound Prisma adapter (`OrderRepository` and
`OrderUnitOfWork`). The event goes through the outbound `OrderEventPublisher`.

## 2. Sequence and failure points

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant H as HTTP adapter
    participant U as PlaceOrder
    participant W as OrderUnitOfWork
    participant E as OrderEventPublisher

    C->>H: POST /orders (addressId)
    break invalid body
        H-->>C: 400
    end
    H->>U: execute(userId, addressId)

    rect rgba(128, 128, 128, 0.12)
        Note over U,W: repository.transaction(). Any error rolls everything back.

        U->>W: findCheckoutCart(userId)
        W-->>U: cart, lines, products
        break cart missing or empty
            U-->>H: CART_EMPTY
        end

        U->>W: findAddress(userId, addressId)
        W-->>U: address
        break not found or not the user's
            U-->>H: ADDRESS_NOT_FOUND
        end

        Note over U: domain: check lines, calculate totals
        break hidden product or not enough stock
            U-->>H: PRODUCT_UNAVAILABLE / INSUFFICIENT_STOCK
        end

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

When the use case throws an `OrderError`, the router's error middleware maps its code to a status
(section 7 of the spec): `ADDRESS_NOT_FOUND` → 404, every other code here → 409.

## 3. Data at each boundary

| Boundary              | Data |
| --------------------- | ---- |
| Request body          | `addressId` |
| Auth context          | `userId` (the email passed today is unused and is dropped) |
| Cart read             | `cartId`, lines: `itemId`, `quantity`, product: `id`, `name`, `summary`, `price`, `stock`, `isHidden` |
| Address read          | `fullName`, `phone`, `city`, `street`, `building` |
| Calculated            | `subtotal`, `shippingFee` (0), `total`, `expiresAt` (clock + 10 minutes) |
| Event                 | `orderId` |
| Response `data.order` | `id`, `status`, `total`, `createdAt` |

## 4. Differences from today

| Step | Today | Proposed |
| ---- | ----- | -------- |
| Cart lines | Cleared last, deleted count ignored | Claimed before stock changes, count checked |
| Stock | Updated in cart order | Updated in `productId` order |
| Writes | Order, then items, then stock | Stock first, then the order in one nested write |
| Event | Emitted inside the transaction | Published after commit |
| Errors | `AppError` with a status, thrown from the service | `OrderError` with a code, mapped to a status in the HTTP adapter |
