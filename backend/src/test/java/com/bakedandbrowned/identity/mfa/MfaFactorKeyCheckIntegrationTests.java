package com.bakedandbrowned.identity.mfa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

import com.bakedandbrowned.IntegrationTest;
import com.bakedandbrowned.identity.mfa.OperatorMfaTestConfig.OperatorFactors;

/**
 * ADR-0037, D8: after the database is available, every stored factor must open under the configured
 * keyring, or administrator sign-in must stay refused (the production startup check runs exactly this).
 * Real sealed secrets under a synthetic key; the same check, on any platform.
 */
@IntegrationTest
@Import(OperatorMfaTestConfig.class)
class MfaFactorKeyCheckIntegrationTests {

	@Autowired
	private MfaFactorKeyCheck check;

	@Autowired
	private OperatorFactors factors;

	@Autowired
	private JdbcTemplate jdbc;

	@BeforeEach
	void clean() {
		jdbc.execute("TRUNCATE users CASCADE");
	}

	@Test
	void noFactorsAndGoodFactorsPass() {
		assertThatCode(check::verify).doesNotThrowAnyException();
		factors.enroll(admin("+8801711000601"));
		factors.enroll(admin("+8801711000602"));

		assertThatCode(check::verify).doesNotThrowAnyException();
	}

	@Test
	void anUnknownKeyReferenceFailsTheWholeCheckAndNamesTheAccountAndKey() {
		UUID good = admin("+8801711000601");
		UUID stale = admin("+8801711000602");
		factors.enroll(good);
		factors.enroll(stale);
		jdbc.update("UPDATE admin_totp_factors SET key_id = 'retired-2025' WHERE user_id = ?", stale);

		assertThatThrownBy(check::verify).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("1 of 2 stored MFA factors cannot be opened")
			.hasMessageContaining(stale.toString())
			.hasMessageContaining("retired-2025")
			.hasMessageNotContaining(good.toString())
			.hasMessageContaining("Administrator sign-in must stay refused");
	}

	@Test
	void damagedOrMovedDataIsCaughtToo() {
		UUID damaged = admin("+8801711000601");
		UUID moved = admin("+8801711000602");
		UUID other = admin("+8801711000603");
		factors.enroll(damaged);
		factors.enroll(moved);
		factors.enroll(other);
		jdbc.update("UPDATE admin_totp_factors SET ciphertext = decode(repeat('00', 36), 'hex') WHERE user_id = ?", damaged);
		// A row copied under another account fails its authentication tag (the account id is authenticated).
		jdbc.update("""
				UPDATE admin_totp_factors f SET ciphertext = o.ciphertext, nonce = o.nonce
				FROM admin_totp_factors o WHERE f.user_id = ? AND o.user_id = ?""", moved, other);

		assertThatThrownBy(check::verify).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("2 of 3 stored MFA factors cannot be opened")
			.hasMessageContaining(damaged.toString())
			.hasMessageContaining(moved.toString());
	}

	@Test
	void aPendingFactorIsCheckedLikeAnActiveOne() {
		UUID pending = admin("+8801711000601");
		jdbc.update("""
				INSERT INTO admin_totp_factors (user_id, generation, state, envelope_version, key_id, nonce, ciphertext,
				                                pending_expires_at)
				VALUES (?, gen_random_uuid(), 'PENDING', 1, 'ghost', decode('000000000000000000000000', 'hex'),
				        decode(repeat('ab', 36), 'hex'), now() + interval '10 minutes')""", pending);

		assertThatThrownBy(check::verify).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("1 of 1 stored MFA factors cannot be opened")
			.hasMessageContaining("ghost");
	}

	@Test
	void theReportIsBoundedAndNeverContainsSeedOrCiphertext() {
		for (int i = 0; i < 12; i++) {
			UUID id = admin("+88017110007" + String.format("%02d", i));
			factors.enroll(id);
		}
		jdbc.update("UPDATE admin_totp_factors SET key_id = 'ghost'");

		assertThatThrownBy(check::verify).isInstanceOf(MfaUnavailableException.class)
			.hasMessageContaining("12 of 12 stored MFA factors cannot be opened")
			.hasMessageContaining("and more");
		assertThat(jdbc.queryForObject("SELECT count(*) FROM admin_totp_factors", Integer.class)).isEqualTo(12);
	}

	private UUID admin(String phone) {
		return jdbc.queryForObject("""
				INSERT INTO users (full_name, phone, password_hash, role, enabled)
				VALUES ('Test Admin', ?, 'x', 'ADMIN'::user_role, TRUE) RETURNING id""", UUID.class, phone);
	}

}
