<?php
/**
 * Plugin Name: Foxhound for WooCommerce
 * Plugin URI: https://foxhoundapp.com/?via=woocommerce
 * Description: Tells Foxhound which order each Stripe payment belongs to, so it sends shoppers back to your store to pay and stops when an order no longer needs it.
 * Version: 1.0.0
 * Requires at least: 6.5
 * Requires PHP: 7.4
 * Requires Plugins: woocommerce
 * Author: Foxhound
 * Author URI: https://foxhoundapp.com
 * License: GPL-2.0-or-later
 * License URI: https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain: foxhound-for-woocommerce
 *
 * @package FoxhoundForWooCommerce
 */

defined( 'ABSPATH' ) || exit;

require_once __DIR__ . '/includes/metadata.php';
require_once __DIR__ . '/includes/close-payments.php';

add_action(
	'before_woocommerce_init',
	static function () {
		if ( class_exists( \Automattic\WooCommerce\Utilities\FeaturesUtil::class ) ) {
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', __FILE__, true );
			\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'cart_checkout_blocks', __FILE__, true );
		}
	}
);

add_filter(
	'plugin_action_links_' . plugin_basename( __FILE__ ),
	static function ( $links ) {
		$links[] = sprintf(
			'<a href="%s" target="_blank" rel="noopener">%s</a>',
			esc_url( 'https://foxhoundapp.com/?via=woocommerce' ),
			esc_html__( 'Open Foxhound', 'foxhound-for-woocommerce' )
		);
		return $links;
	}
);

add_action(
	'admin_notices',
	static function () {
		$screen = get_current_screen();
		if ( ! $screen || 'plugins' !== $screen->id || ! current_user_can( 'activate_plugins' ) || foxhound_wc_gateways() ) {
			return;
		}
		printf(
			'<div class="notice notice-warning"><p>%s</p></div>',
			esc_html__( 'Foxhound for WooCommerce needs one of these to take card payments: WooCommerce Stripe Gateway, Payment Plugins for Stripe, or FunnelKit Stripe.', 'foxhound-for-woocommerce' )
		);
	}
);
