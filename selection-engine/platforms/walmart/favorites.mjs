// walmart/favorites.mjs — 关键词收藏夹（会改账号；只有用户明确 --save/--del 时才调用）
import {guardedCall as callTool} from '../core/budget.mjs';

export async function addFavorite(keyword, {dict = 'core-words'} = {}) {
  return callTool('walmart_favorite_keyword', {keyword, dict});
}

export async function moveFavorite(keyword, {fromDict = 'core-words', toDict = 'long-tail-words'} = {}) {
  return callTool('walmart_change_favorite_keyword', {keyword, from_dict: fromDict, to_dict: toDict});
}

export async function listFavorites({dict = null, page = 1} = {}) {
  return callTool('walmart_get_favorite_keyword', {...(dict ? {dict} : {}), page});
}

export async function listFavoriteDicts({page = 1} = {}) {
  return callTool('walmart_get_favorite_keyword_dict', {page});
}

export async function delFavorite(keyword, {dict = 'core-words'} = {}) {
  return callTool('walmart_del_favorite_keyword', {keyword, dict});
}
