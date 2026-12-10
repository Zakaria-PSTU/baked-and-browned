package com.bakedandbrowned.identity;

import java.util.Locale;

import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.context.EnvironmentAware;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

import com.bakedandbrowned.identity.mfa.MfaHost;
import com.bakedandbrowned.identity.mfa.MfaReadiness;

/**
 * The operator command's counterpart of {@code ProductionReadinessCheck} (ADR-0037, D8): for every
 * mode except the bootstrap, which needs no MFA, it requires a supported platform and a usable MFA
 * keyring (path, permissions, format) <b>before the database or Flyway is touched</b>, because it is a
 * {@link BeanFactoryPostProcessor}, run before any ordinary bean exists. A command that cannot
 * possibly succeed therefore opens no connection and migrates nothing.
 * <p>
 * It applies to the {@code provision-admin} profile alone, with or without {@code prod}; there is no
 * profile, property or variable that turns it off. It does not read passwords or codes and judges only
 * the mode and the keyring setting. Whether the authorizer's factor opens is judged after the database,
 * by the verification itself: a factor that cannot be opened must not stop an operator from resetting it.
 */
@Component
@Profile("provision-admin")
class OperatorModeReadiness implements BeanFactoryPostProcessor, EnvironmentAware {

	private @Nullable Environment environment;

	@Override
	public void setEnvironment(Environment environment) {
		this.environment = environment;
	}

	@Override
	public void postProcessBeanFactory(ConfigurableListableBeanFactory beanFactory) {
		Environment env = environment != null ? environment : beanFactory.getBean(Environment.class);
		String mode = env.getProperty("ADMIN_PROVISION_MODE", "first").strip().toLowerCase(Locale.ROOT);
		if (mode.startsWith("mfa-") || AdminProvisioningRunner.PRIVILEGED_MODES.contains(mode)) {
			MfaHost.requireSupportedPlatform();
			MfaReadiness.requireKeyring(env.getProperty("app.security.mfa.keyring-file"));
		}
	}

}
