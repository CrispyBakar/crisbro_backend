-- Fail safely if legacy conflicts exist. No entitlement is removed or rewritten.
CREATE UNIQUE INDEX "UserBirthdayTreat_active_promo_code_key"
ON "UserBirthdayTreat" ("promo_code_id")
WHERE status IN ('pending', 'claimed');

-- Revocation covers administrative writes AND background CRM synchronization.
CREATE FUNCTION revoke_changed_user_sessions() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.role IS DISTINCT FROM OLD.role THEN
    DELETE FROM "Session" WHERE user_id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER revoke_changed_user_sessions AFTER UPDATE ON "User"
FOR EACH ROW EXECUTE FUNCTION revoke_changed_user_sessions();

CREATE FUNCTION revoke_changed_customer_sessions() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.user_id IS NOT NULL THEN
    DELETE FROM "Session" WHERE user_id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER revoke_changed_customer_sessions AFTER UPDATE ON "Customer"
FOR EACH ROW EXECUTE FUNCTION revoke_changed_customer_sessions();

-- Serialize session issuance/renewal with deactivation, including CRM writes.
CREATE FUNCTION enforce_session_account_status() RETURNS trigger AS $$
DECLARE account_status text; customer_status text;
BEGIN
  SELECT status::text INTO account_status FROM "User" WHERE user_id = NEW.user_id FOR UPDATE;
  SELECT lower(status) INTO customer_status FROM "Customer" WHERE user_id = NEW.user_id FOR UPDATE;
  IF account_status IS DISTINCT FROM 'active' OR customer_status IN ('inactive', 'suspended', 'deactivated') THEN
    RAISE EXCEPTION 'Inactive account cannot hold a session' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER enforce_session_account_status BEFORE INSERT OR UPDATE ON "Session"
FOR EACH ROW EXECUTE FUNCTION enforce_session_account_status();
