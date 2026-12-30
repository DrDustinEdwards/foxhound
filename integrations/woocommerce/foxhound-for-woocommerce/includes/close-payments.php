<?php
/**
 * When an order is canceled, or paid after a card failed (by bank transfer, by hand, or by card), the card payments
 * still waiting on it are canceled at Stripe. Foxhound stops on that.
 *
 * @package FoxhoundForWooCommerce
 */

defined( 'ABSPATH' ) || exit;

const FOXHOUND_WC_CLOSE_HOOK = 'foxhound_wc_close_payments';
const FOXHOUND_WC_ATTEMPTS   = 5;

/** Paid, awaiting a bank transfer or cheque, or given up: no card is owed. */
const FOXHOUND_WC_SETTLED = array( 'processing', 'completed', 'on-hold', 'refunded', 'cancelled', 'trash' );

/** @return array<string,true> Which of the supported Stripe plugins are active. */
function foxhound_wc_gateways() {
	$found = array();
	if ( class_exists( 'WC_Stripe_API' ) ) {
		$found['woocommerce'] = true;
	}
	if ( class_exists( 'WC_Stripe_Gateway' ) ) {
		$found['paymentplugins'] = true;
	}
	if ( class_exists( '\FKWCS\Gateway\Stripe\Helper' ) ) {
		$found['funnelkit'] = true;
	}
	return $found;
}

/** Whether the order's payment method is a card gateway of one of the supported plugins. */
function foxhound_wc_by_card( WC_Order $order ) {
	$method = (string) $order->get_payment_method();
	return 0 === strpos( $method, 'stripe' ) || 0 === strpos( $method, 'fkwcs_' );
}

/** Stripe's search runs behind by up to a minute, so nothing is looked for at once. */
function foxhound_wc_close_later( $order_id, $delay ) {
	if ( function_exists( 'as_schedule_single_action' ) && foxhound_wc_gateways() ) {
		as_schedule_single_action( time() + $delay, FOXHOUND_WC_CLOSE_HOOK, array( (int) $order_id, 1 ), 'foxhound' );
	}
}

add_action(
	'woocommerce_order_status_changed',
	static function ( $order_id, $from, $to, $order ) {
		if ( ! $order->get_meta( FOXHOUND_WC_PAYMENT_META ) ) {
			return;
		}
		if ( 'cancelled' === $to ) {
			foxhound_wc_close_later( $order_id, 5 * MINUTE_IN_SECONDS );
			return;
		}
		// An hour on, so a card payment that settled the order has reached Foxhound before an older one is canceled.
		if ( in_array( $to, FOXHOUND_WC_SETTLED, true ) ) {
			foxhound_wc_close_later( $order_id, HOUR_IN_SECONDS );
		}
	},
	10,
	4
);

add_action(
	'woocommerce_before_trash_order',
	static function ( $order_id, $order = null ) {
		$order = $order instanceof WC_Order ? $order : wc_get_order( $order_id );
		if ( $order && $order->get_meta( FOXHOUND_WC_PAYMENT_META ) ) {
			foxhound_wc_close_later( $order_id, 5 * MINUTE_IN_SECONDS );
		}
	},
	10,
	2
);

// WooCommerce cancels an unpaid order after an hour, which would end its recovery before the first email. One whose
// card was tried is marked failed instead: it holds no stock and can still be paid.
add_filter(
	'woocommerce_cancel_unpaid_order',
	static function ( $cancel, $order ) {
		if ( ! $cancel || ! $order->get_meta( FOXHOUND_WC_PAYMENT_META ) || ! foxhound_wc_by_card( $order ) ) {
			return $cancel;
		}
		$order->update_status( 'failed', __( 'Card payment not completed. Marked failed instead of canceled, so it can still be paid.', 'foxhound-for-woocommerce' ) );
		return false;
	},
	20,
	2
);

/**
 * @param int $order_id Order whose failed payments are to be canceled.
 * @param int $attempt  Counted from 1.
 */
function foxhound_wc_close_payments( $order_id, $attempt = 1 ) {
	$order = wc_get_order( $order_id );
	// Reopened since this was scheduled: the shopper can pay it again.
	if ( ! $order || ! in_array( $order->get_status(), FOXHOUND_WC_SETTLED, true ) ) {
		return;
	}
	$ok     = true;
	$closed = 0;
	foreach ( array_keys( foxhound_wc_gateways() ) as $gateway ) {
		try {
			$ok = call_user_func_array( "foxhound_wc_close_{$gateway}", array( $order, &$closed ) ) && $ok;
		} catch ( Throwable $e ) {
			$ok = false;
		}
	}
	if ( $closed ) {
		$order->add_order_note( __( 'Failed card payment canceled at Stripe, so Foxhound stops its reminders.', 'foxhound-for-woocommerce' ) );
	}
	if ( $ok ) {
		return;
	}
	if ( $attempt < FOXHOUND_WC_ATTEMPTS ) {
		as_schedule_single_action( time() + $attempt * 10 * MINUTE_IN_SECONDS, FOXHOUND_WC_CLOSE_HOOK, array( (int) $order_id, $attempt + 1 ), 'foxhound' );
		return;
	}
	$order->add_order_note( __( 'Foxhound could not cancel this order\'s failed card payment at Stripe. Stop its reminders in Foxhound.', 'foxhound-for-woocommerce' ) );
}
add_action( FOXHOUND_WC_CLOSE_HOOK, 'foxhound_wc_close_payments', 10, 2 );

/** Stripe's search query for every payment made for this order. */
function foxhound_wc_search( WC_Order $order ) {
	return 'metadata["foxhound_order"]:"' . addcslashes( $order->get_order_key(), '\\"' ) . '"';
}

/** @param int $closed Goes up by one when Stripe canceled the payment. */
function foxhound_wc_count( $canceled, &$closed ) {
	$closed += $canceled ? 1 : 0;
	return $canceled;
}

/**
 * Only a payment waiting for a card, or for its bank's 3D Secure page. One that succeeded or is clearing is never
 * touched, nor is one waiting for a voucher or bank transfer, which is how an order on hold gets paid.
 */
function foxhound_wc_open_ids( $payments ) {
	$ids = array();
	foreach ( (array) $payments as $payment ) {
		$status = $payment->status ?? '';
		$next   = $payment->next_action->type ?? '';
		if ( 'requires_payment_method' === $status || ( 'requires_action' === $status && in_array( $next, array( 'use_stripe_sdk', 'redirect_to_url' ), true ) ) ) {
			$ids[] = $payment->id;
		}
	}
	return $ids;
}

// It does not record the mode an order was paid in, so both configured keys are asked.
function foxhound_wc_close_woocommerce( WC_Order $order, &$closed = 0 ) {
	$ok       = true;
	$settings = WC_Stripe_Helper::get_stripe_settings();
	try {
		foreach ( array( 'test' => 'test_secret_key', 'live' => 'secret_key' ) as $mode => $setting ) {
			// Never connected in this mode: it made no payment to cancel. An empty key would be swapped for the other's.
			if ( empty( $settings[ $setting ] ) ) {
				continue;
			}
			WC_Stripe_API::set_secret_key_for_mode( $mode );
			$found = WC_Stripe_API::retrieve( 'payment_intents/search?limit=100&query=' . rawurlencode( foxhound_wc_search( $order ) ) );
			if ( is_wp_error( $found ) || ! isset( $found->data ) ) {
				$ok = false;
				continue;
			}
			foreach ( foxhound_wc_open_ids( $found->data ) as $id ) {
				$result = WC_Stripe_API::request( array( 'cancellation_reason' => 'abandoned' ), "payment_intents/{$id}/cancel" );
				$ok     = foxhound_wc_count( ! is_wp_error( $result ) && empty( $result->error ), $closed ) && $ok;
			}
		}
	} finally {
		WC_Stripe_API::set_secret_key_for_mode();
	}
	return $ok;
}

function foxhound_wc_close_paymentplugins( WC_Order $order, &$closed = 0 ) {
	if ( ! wc_stripe_get_secret_key( wc_stripe_order_mode( $order ) ) ) {
		return true;
	}
	$stripe = WC_Stripe_Gateway::load()->mode( $order );
	$found  = $stripe->paymentIntents->search(
		array(
			'query' => foxhound_wc_search( $order ),
			'limit' => 100,
		)
	);
	if ( is_wp_error( $found ) ) {
		return false;
	}
	$ok = true;
	foreach ( foxhound_wc_open_ids( $found->data ) as $id ) {
		$result = $stripe->paymentIntents->cancel( $id, array( 'cancellation_reason' => 'abandoned' ) );
		$ok     = foxhound_wc_count( ! is_wp_error( $result ), $closed ) && $ok;
	}
	return $ok;
}

// Its own client for the mode the order was paid in: the gateway's keeps one mode for the whole request.
function foxhound_wc_close_funnelkit( WC_Order $order, &$closed = 0 ) {
	$mode = $order->get_meta( '_fkwcs_payment_mode' ) ?: get_option( 'fkwcs_mode', 'test' );
	$key  = get_option( 'live' === $mode ? 'fkwcs_secret_key' : 'fkwcs_test_secret_key' );
	if ( ! $key ) {
		return true;
	}
	$client = new \FKWCS\Gateway\Stripe\Client( apply_filters( 'fkwcs_api_client_secret', $key ) );
	$found  = $client->payment_intents(
		'search',
		array(
			array(
				'query' => foxhound_wc_search( $order ),
				'limit' => 100,
			),
		)
	);
	if ( empty( $found['success'] ) ) {
		return false;
	}
	$ok = true;
	foreach ( foxhound_wc_open_ids( $found['data']->data ) as $id ) {
		$result = $client->payment_intents( 'cancel', array( $id, array( 'cancellation_reason' => 'abandoned' ) ) );
		$ok     = foxhound_wc_count( ! empty( $result['success'] ), $closed ) && $ok;
	}
	return $ok;
}
