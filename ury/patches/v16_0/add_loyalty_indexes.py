import frappe

# without them a locking read of one member's points locks every row of the table
# (more than one column each: a later schema sync drops a single-column index the doctype does not declare)
INDEXES = (["customer", "loyalty_program", "company"], ["redeem_against", "loyalty_points"], ["invoice", "invoice_type"])


def execute():
	for columns in INDEXES:
		frappe.db.add_index("Loyalty Point Entry", columns)
