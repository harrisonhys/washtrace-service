-- WashTrace initial schema (spec §9). Timestamps are Unix epoch milliseconds.

CREATE TABLE app_users (
  id TEXT PRIMARY KEY,
  auth_issuer TEXT NOT NULL,
  auth_user_id TEXT NOT NULL,
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
  contact_phone TEXT,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','cashier','operational','owner')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  shift TEXT CHECK (shift IS NULL OR length(shift) <= 50),
  station TEXT CHECK (station IS NULL OR length(station) <= 50),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (auth_issuer, auth_user_id)
);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  workflow_json TEXT NOT NULL CHECK (json_valid(workflow_json)),
  config_version INTEGER NOT NULL CHECK (config_version > 0),
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  pricing_mode TEXT NOT NULL CHECK (pricing_mode = 'manual'),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE order_number_sequence (
  id INTEGER PRIMARY KEY AUTOINCREMENT
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE CHECK (order_number GLOB 'ORD-[0-9]*'),
  sequence_id INTEGER NOT NULL UNIQUE REFERENCES order_number_sequence(id) ON DELETE RESTRICT,
  customer_user_id TEXT REFERENCES app_users(id) ON DELETE RESTRICT,
  customer_name TEXT NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 100),
  whatsapp_number TEXT NOT NULL,
  whatsapp_opt_in_at INTEGER,
  whatsapp_opt_in_recorded_by TEXT REFERENCES app_users(id) ON DELETE RESTRICT,
  service_id TEXT NOT NULL REFERENCES services(id) ON DELETE RESTRICT,
  service_name TEXT NOT NULL,
  workflow_json TEXT NOT NULL CHECK (json_valid(workflow_json)),
  service_config_version INTEGER NOT NULL,
  weight_grams INTEGER NOT NULL CHECK (weight_grams BETWEEN 1 AND 1000000),
  notes TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
  pricing_mode TEXT NOT NULL CHECK (pricing_mode = 'manual'),
  pricing_note TEXT CHECK (pricing_note IS NULL OR length(pricing_note) <= 500),
  total_rupiah INTEGER NOT NULL CHECK (total_rupiah BETWEEN 0 AND 1000000000),
  currency TEXT NOT NULL CHECK (currency = 'IDR'),
  payment_status TEXT NOT NULL CHECK (payment_status IN ('belum_lunas','lunas')),
  status TEXT NOT NULL CHECK (status IN ('diterima','dicuci','dikeringkan','disetrika','siap_diambil','selesai')),
  estimated_ready_at INTEGER NOT NULL,
  assigned_staff_id TEXT REFERENCES app_users(id) ON DELETE RESTRICT,
  assigned_at INTEGER,
  assigned_shift TEXT,
  assigned_station TEXT,
  created_by TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  completed_by TEXT REFERENCES app_users(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK ((status = 'selesai') = (completed_at IS NOT NULL AND completed_by IS NOT NULL)),
  CHECK ((completed_at IS NULL) = (completed_by IS NULL)),
  CHECK ((assigned_staff_id IS NULL) = (assigned_at IS NULL))
);

CREATE TABLE order_status_logs (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  sequence_no INTEGER NOT NULL CHECK (sequence_no > 0),
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_by TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  changed_at INTEGER NOT NULL,
  note TEXT CHECK (note IS NULL OR length(note) <= 500),
  UNIQUE (order_id, sequence_no)
);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  amount_rupiah INTEGER NOT NULL CHECK (amount_rupiah >= 0),
  method TEXT NOT NULL CHECK (method IN ('cash','manual_transfer')),
  reference TEXT CHECK (reference IS NULL OR length(reference) <= 100),
  paid_at INTEGER NOT NULL,
  recorded_by TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL,
  CHECK (method <> 'manual_transfer' OR reference IS NOT NULL)
);

CREATE TABLE customer_link_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  code_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  revoked_at INTEGER,
  consumed_order_id TEXT REFERENCES orders(id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX uq_link_code_open ON customer_link_codes(user_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  status_log_id TEXT NOT NULL REFERENCES order_status_logs(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('order_diterima','status_berubah','siap_diambil','selesai')),
  recipient_number TEXT NOT NULL,
  template_key TEXT NOT NULL,
  template_version TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  state TEXT NOT NULL CHECK (state IN ('pending','processing','accepted','sent','delivered','failed','skipped','unknown')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  lease_until INTEGER,
  provider_message_id TEXT,
  last_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  accepted_at INTEGER,
  sent_at INTEGER,
  delivered_at INTEGER,
  UNIQUE (status_log_id, event_type, recipient_number)
);

CREATE TABLE notification_attempts (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE RESTRICT,
  attempt_no INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  outcome TEXT,
  http_status INTEGER,
  error_code TEXT,
  UNIQUE (notification_id, attempt_no)
);

CREATE TABLE idempotency_records (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  operation TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_json TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE (actor_user_id, operation, key)
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES app_users(id) ON DELETE RESTRICT,
  operator_reference TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  request_id TEXT,
  occurred_at INTEGER NOT NULL,
  reason TEXT,
  metadata_json TEXT CHECK (metadata_json IS NULL OR json_valid(metadata_json))
);

-- Indexes (spec §9.13)
CREATE INDEX ix_orders_customer ON orders(customer_user_id, created_at DESC, id DESC);
CREATE INDEX ix_orders_queue ON orders(status, created_at, id);
CREATE INDEX ix_orders_history ON orders(created_at DESC, id DESC);
CREATE INDEX ix_orders_completed ON orders(completed_at);
CREATE INDEX ix_orders_assigned ON orders(assigned_staff_id, assigned_at);
CREATE INDEX ix_logs_timeline ON order_status_logs(order_id, changed_at, id);
CREATE INDEX ix_logs_actor ON order_status_logs(changed_by, changed_at);
CREATE INDEX ix_payments_paid ON payments(paid_at);
CREATE INDEX ix_notifications_due ON notifications(state, next_attempt_at);

-- Service master (spec §7.1). Satuan/Karpet workflows are assumptions to validate.
INSERT INTO services (id, name, workflow_json, config_version, active, pricing_mode, created_at, updated_at) VALUES
  ('cuci_kering',  'Cuci Kering',  '["diterima","dicuci","dikeringkan","siap_diambil","selesai"]', 1, 1, 'manual', 0, 0),
  ('cuci_setrika', 'Cuci Setrika', '["diterima","dicuci","dikeringkan","disetrika","siap_diambil","selesai"]', 1, 1, 'manual', 0, 0),
  ('satuan',       'Satuan',       '["diterima","dicuci","dikeringkan","disetrika","siap_diambil","selesai"]', 1, 1, 'manual', 0, 0),
  ('karpet',       'Karpet',       '["diterima","dicuci","dikeringkan","siap_diambil","selesai"]', 1, 1, 'manual', 0, 0);
