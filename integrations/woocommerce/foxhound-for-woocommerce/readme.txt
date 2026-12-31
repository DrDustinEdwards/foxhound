=== Foxhound for WooCommerce ===
Contributors: foxhoundapp
Tags: failed payments, stripe, woocommerce, recovery
Requires at least: 6.5
Tested up to: 7.2
Requires PHP: 7.4
Requires Plugins: woocommerce
Stable tag: 1.0.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Recover failed card payments without emailing shoppers who no longer owe you.

== Description ==

[Foxhound](https://foxhoundapp.com/?via=woocommerce) emails shoppers whose card payment failed. This plugin works
with it: you need a Foxhound account with your Stripe account connected.

* A shopper who is emailed is sent back to your store's own payment page.
* Subscription payments are paid on your store too, so the new card is saved.
* When an order is canceled, or paid another way such as bank transfer, the reminders stop.
* When the shopper starts over and pays for a new order of at least half as much, the first order's reminders stop too.
* A note on the order says when its reminders stop.
* An unpaid order whose card was tried is marked failed, not canceled, so the shopper can still pay it.

Works with WooCommerce Stripe Gateway, Payment Plugins for Stripe, and FunnelKit Stripe. Checkouts that use Stripe's
Adaptive Pricing are not covered: those payments are made before there is an order. Neither is a payment your other
plugins have already filled with 50 details, the most Stripe allows. Stripe does not offer its search to
businesses in India, so there you stop the reminders for a canceled order in Foxhound.

== External services ==

The plugin sends nothing to Foxhound. It adds your store's address, the order's number and key, and the address of
its payment page to each Stripe payment your Stripe plugin already creates, and it cancels failed Stripe payments for orders
that no longer need them, using your Stripe plugin's own connection to Stripe ([terms](https://stripe.com/legal/ssa),
[privacy policy](https://stripe.com/privacy)).
The order key and the payment address are kept in the payment's metadata on purpose, so anyone who can see your Stripe
account can see them, and can open that order's payment page.
Foxhound reads those payments from the Stripe account you connect to it. See Foxhound's
[terms](https://foxhoundapp.com/terms) and [privacy policy](https://foxhoundapp.com/privacy).

== Installation ==

1. Install and activate the plugin.
2. Connect your Stripe account at [foxhoundapp.com](https://foxhoundapp.com/?via=woocommerce).

== Screenshots ==

1. The email a shopper gets after their card fails.
2. The store's own payment page, where the email sends them.

== Changelog ==

= 1.0.0 =
* First release.
