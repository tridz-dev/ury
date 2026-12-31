import frappe
from frappe.utils import now_datetime


def execute():
	"""Tables merged before merged_at existed get the time of this migrate, so staff need not merge them again:
	a guest at one of them only has to scan the table code again."""
	frappe.db.sql(
		"update `tabURY Table` set merged_at = %s where ifnull(merged_with, '') != '' and merged_at is null",
		now_datetime(),
	)
