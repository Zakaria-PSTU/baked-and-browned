package com.bakedandbrowned.identity.mfa;

import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * Production web application: verifies the stored factors against the keyring once the database is
 * migrated and every bean exists, and before the web server starts to accept requests (ADR-0037, D8).
 * A failure aborts startup, so administrator sign-in is never accepted with missing, invalid or
 * unknown key material. Customer sign-in needs none of this, but a deployment that cannot open its
 * administrators' factors does not start: it is not ready to be launched (see docs/launch-readiness.md).
 * <p>
 * Active only under {@code prod}, and not for the operator command, which verifies the same thing
 * itself before it authenticates anyone. The pre-database half is {@link MfaReadiness}, reached from
 * {@code ProductionReadinessCheck}.
 */
@Component
@Profile("prod & !provision-admin")
class MfaFactorKeyStartupCheck implements SmartInitializingSingleton {

	private final MfaFactorKeyCheck check;

	MfaFactorKeyStartupCheck(MfaFactorKeyCheck check) {
		this.check = check;
	}

	@Override
	public void afterSingletonsInstantiated() {
		check.verify();
	}

}
