# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document

from ury.ury.doctype.ury_service_mode.ury_service_mode import plugin_missing


class URYSelfOrderingProfile(Document):
    def before_insert(self):
        # Per-profile secret used to sign stateless QR table/pickup tokens
        # (see ury/ury/api/self_ordering.py). Never exposed via the API.
        if not self.qr_signing_secret:
            self.qr_signing_secret = frappe.generate_hash(length=48)

    def validate(self):
        seen = set()
        for row in self.get("order_types") or []:
            if row.order_type in seen:
                frappe.throw(
                    frappe._("Order type {0} is listed more than once").format(row.order_type),
                    frappe.ValidationError,
                )
            seen.add(row.order_type)
        self._validate_service_modes()
        from ury.ury.ordering import policy

        policy.validate_profile(self)

    def _validate_service_modes(self):
        seen = set()
        for row in self.get("service_modes") or []:
            if row.service_mode in seen:
                frappe.throw(
                    frappe._("Service mode {0} is listed more than once").format(row.service_mode),
                    frappe.ValidationError,
                )
            seen.add(row.service_mode)
            if row.enabled and plugin_missing(frappe.get_cached_doc("URY Service Mode", row.service_mode)):
                frappe.throw(
                    frappe._("SM_MODE_NOT_IMPLEMENTED: service mode {0} has no registered plug-in").format(
                        row.service_mode
                    ),
                    frappe.ValidationError,
                )
