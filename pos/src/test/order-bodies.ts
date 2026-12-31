/**
 * Cart states and the `sync_order` bodies the register sent for them before the
 * register redesign (recorded against commit 56e05c05). The redesign must not
 * change what is sent.
 */
export const posProfile = {
  name: 'Till 1',
  cashier: 'cashier@example.com',
  owner: 'owner@example.com',
  branch: 'Main',
  company: 'Co',
  role_allowed_for_billing: [{ role: 'URY Cashier' }],
};

const lines = [
  { uniqueId: 'u1', id: 'BIRYANI', item: 'BIRYANI', name: 'Chicken Biryani', price: 45, quantity: 2, comment: 'no chilli' },
  {
    uniqueId: 'u2',
    id: 'TEA',
    item: 'TEA',
    name: 'Tea',
    price: 5,
    quantity: 1,
    selectedVariant: { id: 'TEA-L', name: 'Large', price: 8 },
    reservationLineKey: 'row-key-2',
  },
];

const items = [
  { item: 'BIRYANI', item_name: 'Chicken Biryani', rate: 45, qty: 2, comment: 'no chilli', reservation_line_key: 'u1' },
  { item: 'TEA', item_name: 'Tea', rate: 8, qty: 1, reservation_line_key: 'row-key-2' },
];

const base = {
  activeOrders: lines,
  posProfile,
  paymentModes: ['Cash', 'Card'],
  selectedCustomer: { id: 'CUST-1', name: 'Walk-in', phone: '' },
  selectedAggregator: null,
  selectedTable: null,
  selectedRoom: null,
  isUpdatingOrder: false,
  originalOrderType: null,
  orderId: null,
  lastModifiedTime: null,
  orderComment: 'Ring the bell',
  noOfPax: 1,
};

export const newTakeAway = {
  state: { ...base, selectedOrderType: 'Take Away' as const },
  body: {
    items,
    no_of_pax: 1,
    pos_profile: 'Till 1',
    order_type: 'Take Away',
    customer: 'CUST-1',
    cashier: 'cashier@example.com',
    owner: 'owner@example.com',
    mode_of_payment: 'Cash',
    last_invoice: null,
    invoice: null,
    waiter: 'cashier@example.com',
    comments: 'Ring the bell',
  },
};

export const editedDelivery = {
  state: {
    ...base,
    selectedOrderType: 'Delivery' as const,
    originalOrderType: 'Delivery' as const,
    isUpdatingOrder: true,
    orderId: 'INV-7',
    lastModifiedTime: '2026-12-31 10:00:00.000000',
    noOfPax: 3,
  },
  body: {
    ...newTakeAway.body,
    order_type: 'Delivery',
    no_of_pax: 3,
    last_invoice: 'INV-7',
    last_modified_time: '2026-12-31 10:00:00.000000',
    invoice: 'INV-7',
  },
};
