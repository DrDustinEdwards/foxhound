<?php
/**
 * Runs in a real WordPress with WooCommerce and the three Stripe plugins, as wordpress.org serves them today, so a
 * release that renames a filter or a method fails here. Stripe itself is answered below. Run by
 * .github/workflows/woocommerce.yml; the command there also runs it on your own machine.
 */

// Without this WordPress answers a failure with its "critical error" page and hides which one.
define( 'WP_DISABLE_FATAL_ERROR_HANDLER', true );
require '/wordpress/wp-load.php';
ini_set( 'display_errors', '1' );

$failures = array();
$check    = static function ( $name, $actual, $expected ) use ( &$failures ) {
	if ( $actual !== $expected ) {
		$failures[] = "$name: expected " . wp_json_encode( $expected ) . ', got ' . wp_json_encode( $actual );
	}
};
$tried    = static function ( $method = 'stripe' ) {
	$order = wc_create_order( array( 'created_via' => 'checkout' ) );
	$order->set_payment_method( $method );
	$order->save();
	foxhound_wc_metadata( array(), $order );
	return $order;
};
$delay    = static function ( $order_id ) {
	$next = as_next_scheduled_action( FOXHOUND_WC_CLOSE_HOOK, array( $order_id, 1 ), 'foxhound' );
	return $next ? (int) round( ( $next - time() ) / MINUTE_IN_SECONDS ) : null;
};

update_option( 'woocommerce_stripe_settings', array( 'testmode' => 'yes', 'test_secret_key' => 'sk_test_official', 'secret_key' => '' ) );
stripe_wc()->api_settings->init_settings();
stripe_wc()->api_settings->settings['mode']            = 'test';
stripe_wc()->api_settings->settings['secret_key_test'] = 'sk_test_pp';
update_option( 'fkwcs_mode', 'test' );
update_option( 'fkwcs_test_secret_key', 'sk_test_fk' );
update_option( 'fkwcs_secret_key', 'sk_live_fk' );

$check( 'gateways', array_keys( foxhound_wc_gateways() ), array( 'woocommerce', 'paymentplugins', 'funnelkit' ) );

// What each Stripe plugin puts on a payment, built by its own code.
$order    = wc_create_order();
$gateways = WC()->payment_gateways()->payment_gateways();
$official = new WC_Stripe_UPE_Payment_Gateway();
$source   = (object) array( 'customer' => null, 'source' => null, 'source_object' => null, 'payment_method' => null );
$payments = array(
	'official checkout' => $official->get_metadata_from_order( $order ),
	'official renewal'  => $official->generate_payment_request( $order, $source )['metadata'],
	'payment plugins'   => $gateways['stripe_cc']->payment_controller->get_payment_intent_args( $order )['metadata'],
	'funnelkit'         => $gateways['fkwcs_stripe']->add_metadata( $order ),
);
foreach ( $payments as $name => $metadata ) {
	$check( "$name order", $metadata['foxhound_order'] ?? null, $order->get_order_key() );
	$check( "$name page", $metadata['foxhound_pay_url'] ?? null, set_url_scheme( $order->get_checkout_payment_url(), 'https' ) );
	$check( "$name names the order", (string) ( $metadata['order_id'] ?? '' ), (string) $order->get_id() );
	$check( "$name names the store", isset( $metadata['site_url'] ), true );
}
$check( 'no order yet', apply_filters( 'wc_stripe_payment_metadata', array( 'a' => 'b' ), null, null ), array( 'a' => 'b' ) );
$own = foxhound_wc_metadata( array( 'order_id' => 'A-100', 'site_url' => 'http://own.example' ), $order );
$check( 'keeps the Stripe plugin\'s own values', array( $own['order_id'], $own['site_url'] ), array( 'A-100', 'http://own.example' ) );
$full = array( 'gateway_id' => 'x' );
for ( $i = 1; $i < 50; $i++ ) {
	$full[ "product_$i" ] = 'x';
}
$full = foxhound_wc_metadata( $full, $order );
$check( 'a full cart', array( count( $full ), isset( $full['gateway_id'], $full['foxhound_pay_url'], $full['foxhound_order'], $full['site_url'] ) ), array( 50, true ) );

$full = array_fill_keys( range( 1, 50 ), 'x' );
$check( 'no room at all', foxhound_wc_metadata( $full, $order ), $full );

// When an order's open payments are looked for, in minutes.
foreach ( array( 'cancelled' => 5, 'processing' => 60, 'on-hold' => 60, 'failed' => null ) as $status => $minutes ) {
	$order = $tried();
	$order->update_status( $status );
	$check( "$status order", $delay( $order->get_id() ), $minutes );
}
$order = wc_create_order();
$order->update_status( 'cancelled' );
$check( 'order never paid by card', $delay( $order->get_id() ), null );
$order = $tried();
$id    = $order->get_id();
$order->delete( false );
$check( 'trashed order', $delay( $id ), 5 );

// WooCommerce's own sweep of unpaid orders.
update_option( 'woocommerce_manage_stock', 'yes' );
update_option( 'woocommerce_hold_stock_minutes', '60' );
$by_card = $tried();
$untried = wc_create_order( array( 'created_via' => 'checkout' ) );
foreach ( array( $by_card, $untried ) as $order ) {
	$order->set_date_modified( time() - DAY_IN_SECONDS );
	$order->save();
	global $wpdb;
	$old = gmdate( 'Y-m-d H:i:s', time() - DAY_IN_SECONDS );
	$wpdb->update( $wpdb->posts, array( 'post_modified' => $old, 'post_modified_gmt' => $old ), array( 'ID' => $order->get_id() ) );
	$wpdb->update( $wpdb->prefix . 'wc_orders', array( 'date_updated_gmt' => $old ), array( 'id' => $order->get_id() ) );
}
wc_cancel_unpaid_orders();
$check( 'unpaid, card tried', wc_get_order( $by_card->get_id() )->get_status(), 'failed' );
$check( 'unpaid, card not tried', wc_get_order( $untried->get_id() )->get_status(), 'cancelled' );

// Canceling at Stripe, through each plugin's own client.
$calls  = array();
$stripe = static function ( $method, $url, $key ) use ( &$calls ) {
	$path    = strtok( substr( $url, strlen( 'https://api.stripe.com/v1/' ) ), '?' );
	$calls[] = strtoupper( $method ) . " $path $key";
	return false !== strpos( $path, 'search' )
		? '{"object":"search_result","has_more":false,"data":[{"object":"payment_intent","id":"pi_open","status":"requires_payment_method"},{"object":"payment_intent","id":"pi_bank","status":"requires_action","next_action":{"type":"use_stripe_sdk"}},{"object":"payment_intent","id":"pi_transfer","status":"requires_action","next_action":{"type":"display_bank_transfer_instructions"}},{"object":"payment_intent","id":"pi_paid","status":"succeeded"},{"object":"payment_intent","id":"pi_clearing","status":"processing"}]}'
		: '{"object":"payment_intent","id":"pi_open","status":"canceled"}';
};
add_filter(
	'pre_http_request',
	static function ( $pre, $args, $url ) use ( $stripe ) {
		if ( 0 !== strpos( $url, 'https://api.stripe.com/' ) ) {
			return $pre;
		}
		$key = rtrim( base64_decode( substr( $args['headers']['Authorization'], 6 ) ), ':' );
		return array(
			'headers'  => array(),
			'body'     => $stripe( $args['method'], $url, $key ),
			'response' => array( 'code' => 200, 'message' => 'OK' ),
			'cookies'  => array(),
			'filename' => null,
		);
	},
	10,
	3
);
$answer_library = static function ( $method, $url, $headers ) use ( $stripe ) {
	$key = substr( current( preg_grep( '/^Authorization: /', $headers ) ), strlen( 'Authorization: Bearer ' ) );
	return array( $stripe( $method, $url, $key ), 200, array() );
};
// Payment Plugins carries its own copy of Stripe's library, FunnelKit the plain one.
\PaymentPlugins\Vendor\Stripe\ApiRequestor::setHttpClient(
	new class( $answer_library ) implements \PaymentPlugins\Vendor\Stripe\HttpClient\ClientInterface {
		private $answer;
		public function __construct( $answer ) {
			$this->answer = $answer;
		}
		public function request( $method, $url, $headers, $params, $has_file, $api_mode = 'v1', $retries = null ) {
			return ( $this->answer )( $method, $url, $headers );
		}
	}
);
\Stripe\ApiRequestor::setHttpClient(
	new class( $answer_library ) implements \Stripe\HttpClient\ClientInterface {
		private $answer;
		public function __construct( $answer ) {
			$this->answer = $answer;
		}
		public function request( $method, $url, $headers, $params, $has_file, $api_mode = 'v1', $retries = null ) {
			return ( $this->answer )( $method, $url, $headers );
		}
	}
);
$order = $tried();
foxhound_wc_close_payments( $order->get_id() );
$check( 'an order still owed is left alone', $calls, array() );
$order->update_status( 'cancelled' );
foxhound_wc_close_payments( $order->get_id() );
$closed = static function ( $key ) {
	return array( "GET payment_intents/search $key", "POST payment_intents/pi_open/cancel $key", "POST payment_intents/pi_bank/cancel $key" );
};
$check( 'only the open payments are canceled', $calls, array_merge( $closed( 'sk_test_official' ), $closed( 'sk_test_pp' ), $closed( 'sk_test_fk' ) ) );
$notes = wp_list_pluck( wc_get_order_notes( array( 'order_id' => $order->get_id() ) ), 'content' );
$check( 'one note says the reminders stop', count( preg_grep( '/Foxhound stops its reminders/', $notes ) ), 1 );
$calls = array();
$order->update_meta_data( '_fkwcs_payment_mode', 'live' );
foxhound_wc_close_funnelkit( $order );
$check( 'funnelkit uses the order\'s mode', $calls, $closed( 'sk_live_fk' ) );

if ( $failures ) {
	throw new Exception( "\n" . implode( "\n", $failures ) );
}
