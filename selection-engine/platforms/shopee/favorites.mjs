// shopee/favorites.mjs — 关键词收藏夹（会改账号；只有用户明确 --save/--del 时才调用）
import {guardedCall as callTool} from '../core/budget.mjs';

export async function addFavorite(keyword, {dict = 'core-words', site = 'SG'} = {}) {
  return callTool('shopee_favorite_keyword', {keyword, dict, site});
}

export async function moveFavorite(keyword, {fromDict = 'core-words', toDict = 'long-tail-words', site = 'SG'} = {}) {
  return callTool('shopee_change_favorite_keyword', {keyword, from_dict: fromDict, to_dict: toDict, site});
}

export async function listFavorites({dict = null, site = 'SG', page = 1} = {}) {
  return callTool('shopee_get_favorite_keyword', {...(dict ? {dict} : {}), site, page});
}

export async function listFavoriteDicts({site = 'SG', page = 1} = {}) {
  return callTool('shopee_get_favorite_keyword_dict', {site, page});
}

export async function delFavorite(keyword, {dict = 'core-words', site = 'SG'} = {}) {
  return callTool('shopee_del_favorite_keyword', {keyword, dict, site});
}
