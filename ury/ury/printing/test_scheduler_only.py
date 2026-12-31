import frappe
from frappe.tests.utils import FrappeTestCase

from ury.ury.printing.print_job_poller import poll_active_print_jobs
from ury.ury.printing.recovery import reconcile_active_print_jobs


class TestPrintPollersAreNotEndpoints(FrappeTestCase):
	def test_no_one_can_start_them_over_http(self):
		for method in (poll_active_print_jobs, reconcile_active_print_jobs):
			with self.subTest(method.__name__):
				self.assertNotIn(method, frappe.whitelisted)

	def test_the_scheduler_still_runs_them(self):
		scheduled = str(frappe.get_hooks("scheduler_events", app_name="ury"))
		self.assertIn("ury.ury.printing.print_job_poller.poll_active_print_jobs", scheduled)
		self.assertIn("ury.ury.printing.recovery.reconcile_active_print_jobs", scheduled)
