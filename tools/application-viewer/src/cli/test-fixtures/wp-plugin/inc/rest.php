<?php
namespace Shop;

function register_routes() {
	register_rest_route( 'shop/v1', '/cart/(?P<id>\d+)', [
		'methods'             => 'GET',
		'callback'            => 'Shop\\get_cart',
		'permission_callback' => '__return_true',
	] );
	register_rest_route( 'shop/v1', '/hub/orders', [
		'methods'             => 'GET',
		'callback'            => 'Shop\\get_stats',
		'permission_callback' => 'Shop\\can_view_stats',
	] );
	register_rest_route( 'shop/v1', '/stats', [
		'methods'             => \WP_REST_Server::READABLE,
		'callback'            => 'Shop\\get_stats',
		'permission_callback' => 'Shop\\can_view_stats',
	] );
	order_route( 'cancel' );
	order_route( 'refund' );
}
add_action( 'rest_api_init', 'Shop\\register_routes' );

function order_route( $action ) {
	register_rest_route( 'shop/v1', "/hub/orders/{$action}", [
		'methods'             => 'POST',
		'callback'            => 'Shop\\get_cart',
		'permission_callback' => 'Shop\\can_view_stats',
	] );
}

function can_view_stats() {
	return current_user_can( 'manage_options' );
}

function get_cart( $request ) {
	global $wpdb;
	return $wpdb->get_row( $wpdb->prepare( "SELECT * FROM {$wpdb->prefix}shop_carts WHERE id = %d", $request['id'] ) );
}

function get_stats() {
	return wp_remote_get( 'https://api.stripe.com/v1/balance' );
}
