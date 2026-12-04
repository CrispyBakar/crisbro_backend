// Customer.status is a remote CRM state; null is allowed for incomplete onboarding.
// Explicit inactive/suspended/deactivated CRM states deny access.
const BLOCKED_CUSTOMER_STATES = ["inactive", "suspended", "deactivated"];
function isAccountActive(user) {
  return user?.status === "active" &&
    !BLOCKED_CUSTOMER_STATES.includes(user.customer?.status?.toLowerCase());
}
module.exports = { isAccountActive };
