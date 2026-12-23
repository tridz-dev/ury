"""B05: give every URY Table a QR epoch. Tables created before the field
existed hold 0/NULL; printed QR codes are signed with epoch 1, so they keep
working and the first Rotate QR moves the table to 2."""

import frappe


def execute():
	frappe.reload_doc("ury", "doctype", "ury_table")
	frappe.db.sql("update `tabURY Table` set qr_epoch = 1 where ifnull(qr_epoch, 0) = 0")
