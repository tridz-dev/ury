import frappe
from frappe import _
from frappe.model.document import Document

from ury.loyalty import adjust

RESULT_FIELDS = (
	"approved_by",
	"posted_by",
	"posted_on",
	"points_moved",
	"entries",
	"open_bills",
	"not_collected",
	"refund_note",
)


class URYLoyaltyAdjustment(Document):
	"""A record is made as a request; only the actions below change it (see ury.loyalty.adjust)."""

	def before_insert(self):
		for field in RESULT_FIELDS:
			self.set(field, None)
		if not frappe.flags.get("ury_adjust_undo"):
			self.undo_of = None
		self.status = adjust.REQUESTED
		self.requested_by = frappe.session.user
		adjust.check_new(self)

	def validate(self):
		if not self.is_new() and frappe.flags.get("ury_adjust_write") != self.name:
			frappe.throw(_("A points change cannot be edited. Approve, reject or undo it."))

	def on_trash(self):
		frappe.throw(_("Points changes are a record and cannot be deleted."))


def _reach(name):
	frappe.has_permission(adjust.DOCTYPE, "read", doc=name, throw=True)


@frappe.whitelist(methods=["POST"])
def approve(name):
	_reach(name)
	return adjust.approve(name).status


@frappe.whitelist(methods=["POST"])
def reject(name):
	_reach(name)
	return adjust.reject(name).status


@frappe.whitelist(methods=["POST"])
def undo(name, reason):
	"""Make the undo record of a posted change and return its name. It still has to be approved."""
	_reach(name)
	values = adjust.new_undo(name, reason)
	values.pop("name")
	doc = frappe.get_doc(dict(values, doctype=adjust.DOCTYPE))
	frappe.flags.ury_adjust_undo = True
	try:
		doc.insert()
	finally:
		frappe.flags.ury_adjust_undo = False
	return doc.name
