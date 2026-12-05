if exists("b:current_syntax")
  finish
endif

syn match typstComment "//.*$"
syn region typstBlockComment start="/\*" end="\*/" contains=typstBlockComment
syn match typstHeading "^\s*=\+\s\+.*$"
syn region typstString start=/"/ skip=/\\"/ end=/"/
syn region typstMath start=/\$/ skip=/\\\$/ end=/\$/
syn region typstRawBlock start=/```/ end=/```/
syn region typstRawInline start=/`/ end=/`/
syn match typstKeyword "#\<\(let\|set\|show\|import\|include\|if\|else\|for\|in\|while\|return\|break\|continue\|as\|and\|or\|not\|none\|auto\|true\|false\)\>"
syn match typstFunction "#[a-zA-Z_][a-zA-Z0-9_-]*"
syn match typstLabel "<[a-zA-Z0-9_:-]\+>"
syn match typstRef "@[a-zA-Z0-9_:-]\+"
syn match typstBold "\*[^*]\+\*"
syn match typstItalic "_[^_]\+_"
syn match typstListMarker "^\s*[-+/]\s"

hi def link typstComment Comment
hi def link typstBlockComment Comment
hi def link typstHeading Title
hi def link typstString String
hi def link typstMath Special
hi def link typstRawBlock PreProc
hi def link typstRawInline PreProc
hi def link typstKeyword Keyword
hi def link typstFunction Function
hi def link typstLabel Identifier
hi def link typstRef Constant
hi def link typstBold Bold
hi def link typstItalic Italic
hi def link typstListMarker Statement

let b:current_syntax = "typst"
