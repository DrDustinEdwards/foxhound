<?php
/**
 * What Foxhound reads from a Stripe payment: the store, the order, whether it is for a subscription, and the store's
 * own page to pay it on. Added through each Stripe plugin's metadata filters; nothing is sent anywhere else.
 *
 * @package FoxhoundForWooCommerce
 */

defined( 'ABSPATH' ) || exit;

/** Set on every order a card payment was made for: only those can have one left open at Stripe. */
const FOXHOUND_WC_PAYMENT_META = '_foxhound_payment';

/** Stripe allows 50 metadata keys. */
const FOXHOUND_WC_MAX_KEYS = 50;

/** https whatever ran the request: a renewal from a command-line cron would otherwise name the store as http. */
function foxhound_wc_https( $url ) {
	return esc_url_raw( set_url_scheme( $url, 'https' ) );
}

/**
 * @param mixed         $metadata Metadata a Stripe plugin is about to put on a payment.
 * @param WC_Order|null $order    Its order; null for a payment made before there is one.
 * @return mixed
 */
function foxhound_wc_metadata( $metadata, $order = null ) {
	if ( ! is_array( $metadata ) || ! $order instanceof WC_Order ) {
		return $metadata;
	}
	$added = array(
		'foxhound_pay_url' => foxhound_wc_https( $order->get_checkout_payment_url() ),
		// Unlike the order number, no other plugin rewrites it: the key this plugin later finds the payments by.
		'foxhound_order'   => $order->get_order_key(),
	);
	if ( function_exists( 'wcs_order_contains_subscription' ) && wcs_order_contains_subscription( $order, array( 'any' ) ) ) {
		$added['payment_type'] = 'recurring';
	}
	$added = array_filter(
		$added,
		static function ( $value ) {
			return '' !== $value && strlen( $value ) <= 500;
		}
	);
	// The Stripe plugin's own order number and store address win where it wrote them: its webhooks may check them.
	$own       = $metadata;
	$metadata += array(
		'order_id' => (string) $order->get_id(),
		'site_url' => foxhound_wc_https( get_site_url() ),
	);
	$metadata = array_merge( $metadata, $added );

	// Payment Plugins lists the cart's products until the keys run out. The products make room.
	foreach ( array_reverse( array_keys( $metadata ) ) as $key ) {
		if ( count( $metadata ) <= FOXHOUND_WC_MAX_KEYS ) {
			break;
		}
		if ( 0 === strpos( (string) $key, 'product_' ) ) {
			unset( $metadata[ $key ] );
		}
	}
	// No room: Stripe would refuse the payment.
	if ( count( $metadata ) > FOXHOUND_WC_MAX_KEYS ) {
		return $own;
	}

	if ( ! $order->get_meta( FOXHOUND_WC_PAYMENT_META ) ) {
		$order->update_meta_data( FOXHOUND_WC_PAYMENT_META, '1' );
		$order->save_meta_data();
	}
	return $metadata;
}

// WooCommerce Stripe Gateway (checkout, then renewals and saved cards), Payment Plugins for Stripe, FunnelKit.
add_filter( 'wc_stripe_intent_metadata', 'foxhound_wc_metadata', 20, 2 );
add_filter( 'wc_stripe_payment_metadata', 'foxhound_wc_metadata', 20, 2 );
add_filter( 'wc_stripe_order_meta_data', 'foxhound_wc_metadata', 20, 2 );
add_filter( 'fkwcs_payment_metadata', 'foxhound_wc_metadata', 20, 2 );
