import { registerBlockType } from '@wordpress/blocks';
import Edit from './edit';

registerBlockType( 'shop/cart', { edit: Edit } );
