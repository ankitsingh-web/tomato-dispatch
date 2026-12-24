CREATE TABLE actors (
  id uuid PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  email text UNIQUE,
  password_hash text,
  lat double precision NOT NULL CHECK (lat BETWEEN -85.05112878 AND 85.05112878),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE riders (
  id uuid PRIMARY KEY REFERENCES actors(id),
  capacity integer NOT NULL CHECK (capacity > 0),
  active_load integer NOT NULL DEFAULT 0 CHECK (active_load >= 0),
  reserved_load integer NOT NULL DEFAULT 0 CHECK (reserved_load >= 0),
  CHECK (active_load + reserved_load <= capacity)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES actors(id),
  restaurant_id uuid NOT NULL REFERENCES actors(id),
  rider_id uuid REFERENCES riders(id),
  status text NOT NULL DEFAULT 'PLACED'
    CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  payment_status text NOT NULL DEFAULT 'PENDING'
    CHECK (payment_status IN ('PENDING', 'PAID')),
  total numeric(12,2) NOT NULL CHECK (total > 0),
  items jsonb NOT NULL DEFAULT '[]',
  pickup_lat double precision NOT NULL,
  pickup_lng double precision NOT NULL,
  delivery_lat double precision NOT NULL,
  delivery_lng double precision NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz,
  assigned_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  UNIQUE (customer_id, idempotency_key)
);

CREATE INDEX order_customer_idx ON orders(customer_id, created_at DESC);
CREATE INDEX order_restaurant_idx ON orders(restaurant_id, created_at DESC);
CREATE INDEX order_rider_active_idx ON orders(rider_id) WHERE status IN ('READY','PICKED_UP');

CREATE TABLE rider_offers (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  rider_id uuid NOT NULL REFERENCES riders(id),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','EXPIRED','CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  resolved_at timestamptz
);
CREATE UNIQUE INDEX offer_one_pending_per_order ON rider_offers(order_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX offer_one_accepted_per_order ON rider_offers(order_id) WHERE status = 'ACCEPTED';
CREATE INDEX rider_offer_active_idx ON rider_offers(rider_id, expires_at) WHERE status = 'PENDING';
CREATE INDEX offer_order_history_idx ON rider_offers(order_id, created_at DESC);

CREATE TABLE payment_events (
  id text PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbox (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('dispatch','expire')),
  entity_id uuid NOT NULL,
  run_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX outbox_pending_idx ON outbox(run_at) WHERE published_at IS NULL;
