"""Seed the service mode catalogue: four live modes plus CURBSIDE and DRIVE_THRU (disabled, no plug-in yet).

Existing rows are left as they are, so a site's own edits survive a re-run.
"""

import frappe

PAY_TABLE = ["PAY_AT_END", "PAY_NOW", "PAY_AT_COUNTER"]

SERVICE_MODES = [
    dict(code="TABLE", group="DINING", sort=1, order_type="Dine In", enabled=1,
         proof=["TABLE_QR", "TABLE_DEVICE", "STAFF"], allowed_locations=["AT_TABLE"], timing=["ASAP"],
         required_fields=[], payment_allowed=PAY_TABLE, fire_before_paid=1, kot_table_takeaway=0,
         lifecycle="sm.table.v1", ui_step=None, notifications=["order.served"]),
    dict(code="COUNTER", group="DINING", sort=2, order_type="Dine In", enabled=1,
         proof=["ENTRANCE_CODE", "KIOSK", "STAFF"], allowed_locations=["IN_STORE"], timing=["ASAP"],
         required_fields=[{"key": "table_tent", "type": "string"}], payment_allowed=["PAY_NOW", "PAY_AT_COUNTER"],
         fire_before_paid=0, kot_table_takeaway=0, lifecycle="sm.collect.v1", ui_step="TableTentStep",
         notifications=["order.ready", "order.recall"]),
    dict(code="PICKUP", group="TAKEAWAY", sort=1, order_type="Take Away", enabled=1,
         proof=["NONE"], allowed_locations=["IN_STORE", "AWAY"], timing=["ASAP", "SCHEDULED"],
         required_fields=[{"key": "phone", "type": "phone"}], payment_allowed=["PAY_NOW", "PAY_AT_COUNTER"],
         fire_before_paid=0, kot_table_takeaway=1, lifecycle="sm.collect.v1", ui_step="PickupTimeStep",
         overrides={"IN_STORE": {"required_fields": [{"key": "phone", "type": "phone", "optional": True}],
                                 "timing": ["ASAP"], "ui_step": None}},
         notifications=["order.accepted", "order.ready", "order.recall"]),
    dict(code="DELIVERY", group="TAKEAWAY", sort=2, order_type="Delivery", enabled=1,
         proof=["NONE"], allowed_locations=["AWAY"], timing=["ASAP", "SCHEDULED"],
         required_fields=[{"key": "address", "type": "address"}, {"key": "phone", "type": "phone"}],
         payment_allowed=["PAY_NOW", "CASH_ON_DELIVERY"], fire_before_paid=1, kot_table_takeaway=1,
         lifecycle="sm.delivery.v1", ui_step="AddressStep",
         notifications=["order.accepted", "order.out_for_delivery", "order.delivered"]),
    dict(code="CURBSIDE", group="TAKEAWAY", sort=3, order_type="Take Away", enabled=0,
         proof=["NONE"], allowed_locations=["AWAY"], timing=["ASAP", "SCHEDULED"],
         required_fields=[{"key": "vehicle_plate", "type": "string"}, {"key": "vehicle_colour", "type": "string"},
                          {"key": "bay", "type": "string"}],
         payment_allowed=["PAY_NOW"], fire_before_paid=0, kot_table_takeaway=1, kot_banner="CURBSIDE",
         lifecycle="sm.arrival.v1", arrival_signal=1, ui_step="VehicleStep",
         notifications=["order.ready", "arrival.ack"]),
    dict(code="DRIVE_THRU", group="TAKEAWAY", sort=4, order_type="Take Away", enabled=0,
         proof=["GEOFENCE", "STAFF"], allowed_locations=["AWAY"], timing=["ASAP"],
         required_fields=[{"key": "vehicle_plate", "type": "string"}],
         payment_allowed=["PAY_NOW", "PAY_AT_COUNTER"], fire_before_paid=0, kot_table_takeaway=1,
         kot_banner="DRIVE-THRU", lifecycle="sm.arrival.v1", arrival_signal=1, ui_step="VehicleStep",
         notifications=["order.ready", "arrival.ack"]),
]

JSON_FIELDS = ("proof", "allowed_locations", "timing", "required_fields", "payment_allowed", "overrides", "notifications")


def execute():
    frappe.reload_doc("ury", "doctype", "ury_service_mode")
    frappe.reload_doc("ury", "doctype", "ury_service_mode_setting")
    frappe.reload_doc("ury", "doctype", "ury_self_ordering_profile")
    for spec in SERVICE_MODES:
        if frappe.db.exists("URY Service Mode", spec["code"]):
            continue
        doc = frappe.new_doc("URY Service Mode")
        doc.update({k: (frappe.as_json(v) if k in JSON_FIELDS else v) for k, v in spec.items()})
        doc.label_key = f"mode.{spec['code']}"
        doc.insert(ignore_permissions=True)
