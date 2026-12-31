// The buttons only; the server decides who may do what.
const URY_ADJUST = "ury.ury.doctype.ury_loyalty_adjustment.ury_loyalty_adjustment.";

frappe.ui.form.on("URY Loyalty Adjustment", {
	refresh(frm) {
		if (frm.is_new()) return;
		const run = (method, args) =>
			frappe.call({
				method: URY_ADJUST + method,
				args: Object.assign({ name: frm.doc.name }, args || {}),
				freeze: true,
			});
		if (frm.doc.status === "Requested") {
			const label = frm.doc.action === "Give" ? __("Give Points") : __("Take Points Back");
			frm.add_custom_button(label, () => run("approve").then(() => frm.reload_doc()));
			frm.add_custom_button(__("Reject"), () => run("reject").then(() => frm.reload_doc()));
		} else if (frm.doc.status === "Posted" && !frm.doc.undo_of) {
			frm.add_custom_button(__("Undo"), () =>
				frappe.prompt(
					{ fieldname: "reason", fieldtype: "Small Text", label: __("Reason"), reqd: 1 },
					(values) =>
						run("undo", values).then((r) =>
							frappe.set_route("Form", "URY Loyalty Adjustment", r.message)
						),
					__("Undo")
				)
			);
		}
	},
});
