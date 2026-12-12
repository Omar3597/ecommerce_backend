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
        p2["2. Load cart and address<br/>(no transaction)"]
        p3["3. Check lines, calculate totals<br/>(domain, no I/O)"]
        subgraph tx["Transaction: writes only"]
            p4["4. Claim cart lines"]
            p5["5. Decrement stock<br/>(sorted by productId)"]
            p6["6. Create order"]
        end
        p7["7. Publish event<br/>(after commit)"]
    end

    subgraph others["Other modules (exported repo functions)"]
        cart[(Cart items)]
        address[(Address)]
        product[(Product)]
    end
    order[(Order, items,<br/>snapshots)]
    outside[["Subscriber and queue<br/>(outside this module)"]]

    client -->|"addressId, token"| p1
    p1 -->|"userId, addressId"| p2
    cart -->|"findCartForCheckout"| p2
    address -->|"findAddressSnapshot"| p2
    p2 -->|"lines, address"| p3
    p3 -->|"line ids, quantities"| p4
    p4 -->|"deleteExactCartItems"| cart
    p4 --> p5
    p5 -->|"takeStock"| product
    p5 --> p6
    p3 -->|"totals, address and product copies"| p6
    p6 -->|"PENDING, expiresAt"| order
    p6 -->|"placed order"| p7
    p7 -->|"orderId"| outside
    p7 -->|"201: id, status, total, createdAt"| client
    p2 -. "OrderError" .-> map
    p3 -. "OrderError" .-> map
    tx -. "OrderError" .-> map
    map -. "4xx" .-> client
```

The order adapter writes only the order tables. Cart, address and product are reached through
functions those modules export (spec section 4.4). The event goes through `OrderEventPublisher`.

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

When the use case throws an `OrderError`, the router's error middleware maps its code to a status
(section 7 of the spec): `ADDRESS_NOT_FOUND` → 404, every other code here → 409.

The reads are advisory: claiming the exact lines and the conditional stock decrement re-check what
matters inside the transaction. Product name, summary and price are not re-checked; the order keeps
the values read before the transaction.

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
| Transaction | Wraps every read and write | Writes only; reads and validation run before it |
| Other modules | Order queries their tables directly | Through functions those modules export |
| Event | Emitted inside the transaction | Published after commit |
| Errors | `AppError` with a status, thrown from the service | `OrderError` with a code, mapped to a status in the HTTP adapter |
