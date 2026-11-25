<?php
namespace Shop;

use Shop\Pricing\Price;

class Cart {
	public const UPDATED = 'shop_cart_updated';

	private array $items = [];

	public function add( Price $price ): void {
		$this->items[] = $price;
		do_action( self::UPDATED, $price );
	}

	public static function render_total(): string {
		return apply_filters( 'shop_cart_total', Price::format( 0 ) );
	}
}

function unused_helper() {
	return 'never called';
}
