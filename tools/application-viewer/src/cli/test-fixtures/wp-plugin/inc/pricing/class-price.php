<?php
namespace Shop\Pricing;

use Shop\Cart;

class Price {
	public static function format( $amount ): string {
		return number_format_i18n( $amount, 2 );
	}

	public function attach( Cart $cart ): void {
		$cart->add( $this );
	}
}
