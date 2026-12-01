var config = require( '../build-config.js' );
var gulp = require( 'gulp' );
var gulpif = require( 'gulp-if' );
var wpPot = require( 'gulp-wp-pot' );
var sort = require( 'gulp-sort' );
var del = require( 'del' );
var rename = require( 'gulp-rename' );
var replace = require( 'gulp-replace' );
var sass = require( 'gulp-sass' );
var less = require( 'gulp-less' );
var uglify = require( 'gulp-uglify-es' ).default;
var cssnano = require( 'gulp-cssnano' );
var zip = require( 'gulp-zip' );
var unzip = require( 'gulp-unzip' );
var chmod = require( 'gulp-chmod' );
var gutil = require( 'gulp-util' );
var source = require( 'vinyl-source-stream' );
var babel = require( 'gulp-babel' );
var browserify = require( 'browserify' );
var filter = require( 'gulp-filter' );
var moment = require( 'moment' );
var yargs = require( 'yargs' );
var request = require( 'request' );
var merge = require( 'merge-stream' );
var fs = require( 'fs' );
var path = require( 'path' );

var args = yargs.argv;
if ( args.hasOwnProperty( '_' ) ) {
	args.target = args._[ 0 ];
}

var catchDevErrors = function ( plugin ) {
	if ( args.target === 'build:dev' ) {
		plugin.on( 'error', function ( error ) {
			gutil.log( error );
			plugin.emit( 'end' );
		} );
	}
	return plugin;
};

//Change current working directory to plugin root directory.
process.chdir( '..' );

var slug = config.slug;
var outDir = args.outDir || ( args.target === 'build:dev' ? '.' : 'dist' );
var version = args.v;
if ( args.target === 'build:dev' ) version = 'dev';

var jsMinSuffix = config.jsMinSuffix;
var verSuffix = typeof version === 'undefined' ? '' : '-' + version.toString().split( '.' ).splice( 0, 3 ).join( '' );

// In release mode every task that writes to tmp/ waits for clean, so a tmp/ left
// behind by an interrupted build is never trusted. Dev mode and standalone tasks
// keep their current wiring.
var cleanDeps = args.target === 'build:release' ? [ 'clean' ] : [];

gulp.task( 'clean', function () {
	if ( outDir === 'dist' ) {
		console.log( 'Deleting output directory: ' + outDir + ' and tmp' );
		return del( [ outDir, 'tmp' ] );
	}
	// tmp/ is always build scratch. The copy task trusts what it finds there, so a
	// tmp/ left by an interrupted build must go whatever the output directory.
	return del( [ 'tmp' ] );
} );

gulp.task( 'version', [ 'clean' ], function () {
	if ( typeof version === "undefined" ) {
		console.log( "version task requires version number argument." );
		console.log( "E.g. gulp release 1.2.3" );
		return;
	}
	return gulp.src( config.version.src )
	.pipe( replace( /(Stable tag:).*/, '$1 ' + version ) )
	.pipe( replace( /(Build time:).*/, '$1 ' + moment( Date.now() ).format() ) )
	.pipe( replace( /(Version:).*/, '$1 ' + version ) )
	.pipe( replace( /(define\(\s*'[A-Z_]+_VERSION',\s*').*('\s*\);)/, '$1' + version + '$2' ) )
	.pipe( replace( /(define\(\s*'[A-Z_]+_JS_SUFFIX',\s*').*('\s*\);)/, '$1' + jsMinSuffix + '$2' ) )
	.pipe( replace( /(define\(\s*'[A-Z_]+_CSS_SUFFIX',\s*').*('\s*\);)/, '$1' + jsMinSuffix + '$2' ) )
	.pipe( replace( /(define\(\s*'[A-Z_]+_VERSION_SUFFIX',\s*').*('\s*\);)/, '$1' + verSuffix + '$2' ) )
	.pipe( gulp.dest( 'tmp' ) );
} );

gulp.task( 'less', cleanDeps, function () {
	if ( !config.less ) {
		return;
	}
	return gulp.src( config.less.src, { base: '.' } )
	.pipe( catchDevErrors( less( { paths: config.less.include, compress: args.target === 'build:release' } ) ) )
	.pipe( gulp.dest( args.target === 'build:release' ? 'tmp' : '.' ) );
} );

gulp.task( 'sass', cleanDeps, function () {
	if ( !config.sass ) {
		return;
	}
	return gulp.src( config.sass.src, { base: '.' } )
	.pipe( catchDevErrors( sass( { outputStyle: args.target === 'build:release' ? 'compress' : 'nested' } ) ) )
	.pipe( gulp.dest( args.target === 'build:release' ? 'tmp' : '.' ) );
} );

gulp.task( 'css', [ 'less', 'sass' ], function () {

} );

gulp.task( 'babel', cleanDeps, function () {
	if ( typeof config.babel === 'undefined' ) {
		return;
	}

	return gulp.src( config.babel.src, { base: '.' } )
		.pipe( babel( {
			cwd: 'build',
			presets: [
				"@babel/preset-env",
				"@babel/preset-react",
			],
		} ) )
		.pipe( gulp.dest( args.target === 'build:release' ? 'tmp' : '.' ) );
} );

gulp.task( 'browserify', [ 'babel' ], function () {
	if ( typeof config.browserify === 'undefined' ) {
		return;
	}

	var runBrowserify = function ( browserifyConfig ) {
		return browserify( browserifyConfig.src )
		.bundle()
		.on( 'error', function ( e ) {
			gutil.log( e );
		} )
		.pipe( source( browserifyConfig.fileName ) )
		.pipe( gulp.dest( browserifyConfig.dest ) );
	};

	if ( Array.isArray( config.browserify ) ) {
		for ( i = 0; i < config.browserify.length; i++ ) {
			var browserifyOutput = runBrowserify( config.browserify[ i ] );
		}
		return browserifyOutput;
	}
	else {
		return runBrowserify( config.browserify );
	}
} );

// Rewrite the config.css.src patterns so they match the same paths under tmp/.
var tmpCssSrc = function () {
	return config.css.src.map( function ( pattern ) {
		return pattern.charAt( 0 ) === '!' ? '!tmp/' + pattern.substr( 1 ) : 'tmp/' + pattern;
	} );
};

gulp.task( 'minifyCss', [ 'less', 'sass' ], function () {
	if ( !config.css ) {
		return;
	}
	var isRelease = args.target === 'build:release';
	var cssSrc = config.css.src;

	// Hand-written CSS from the working tree.
	var stream = gulp.src( cssSrc, { base: '.' } )
	// In release mode the compiled CSS that less/sass wrote to tmp/ is authoritative,
	// so skip any working-tree copy of it. This also keeps a file from being read and
	// written in tmp/ at the same time.
	.pipe( gulpif( isRelease, filter( function ( file ) {
		return ! fs.existsSync( path.join( 'tmp', file.relative ) );
	} ) ) )
	// This will output the non-minified version
	.pipe( gulpif( isRelease, gulp.dest( 'tmp' ) ) );

	if ( isRelease ) {
		// Compiled CSS lives only in tmp/ on a fresh clone (it is gitignored), so the
		// working tree alone would leave it without a .min.css sibling.
		stream = merge( stream, gulp.src( tmpCssSrc(), { base: 'tmp' } ) );
	}

	return stream
	.pipe( rename( { suffix: '.min' } ) )
	.pipe( cssnano( { zindex: false, reduceIdents: false } ) )
	.pipe( gulp.dest( isRelease ? 'tmp' : '.' ) );
} );

// Release guard: every CSS file in tmp/ that matches config.css.src must have a
// .min.css sibling in tmp/, because the release PHP loads the .min.css.
gulp.task( 'verifyCss', [ 'minifyCss' ], function ( done ) {
	if ( !config.css || args.target !== 'build:release' ) {
		done();
		return;
	}
	var missing = [];
	gulp.src( tmpCssSrc(), { base: 'tmp', read: false } )
	.on( 'data', function ( file ) {
		if ( /\.min\.css$/.test( file.path ) ) {
			return;
		}
		var minPath = file.path.replace( /\.css$/, '.min.css' );
		if ( ! fs.existsSync( minPath ) ) {
			missing.push( path.relative( process.cwd(), minPath ) );
		}
	} )
	.on( 'end', function () {
		if ( missing.length ) {
			gutil.log( gutil.colors.red( '[Error]' ), 'Release build is missing minified CSS:' );
			missing.forEach( function ( minPath ) {
				gutil.log( gutil.colors.red( '  ' + minPath ) );
			} );
			process.exit( 1 );
		}
		done();
	} );
} );

gulp.task( 'minifyJs', [ 'browserify' ], function () {
	if ( !config.js ) {
		return;
	}

	return gulp.src( config.js.src, { base: '.' } )
	.pipe( gulp.dest( 'tmp' ) )
	.pipe( rename( { suffix: '.min' } ) )
	.pipe( uglify().on( 'error', function ( err ) {
		gutil.log( gutil.colors.red( '[Error]' ), err.toString() );
		process.exit( 1 );
	} ) )
	.pipe( gulp.dest( 'tmp' ) );
} );

gulp.task( 'copy', [ 'version', 'verifyCss', 'minifyJs' ], function () {
	if ( ! config.copy ) {
		return;
	}

	var phpFilter = filter( [ '**/*.php' ], { restore: true } );

	// Copy the remaining files and replace certain strings in PHP
	return gulp.src( config.copy.src, { base: '.' } )
	// In release mode the files the earlier tasks wrote to tmp/ (compiled and minified
	// CSS, the versioned plugin file) are authoritative. A working-tree copy of them can
	// be stale output from an earlier dev build, so it is never copied over them.
	.pipe( gulpif( args.target === 'build:release', filter( function ( file ) {
		return file.isDirectory() || ! fs.existsSync( path.join( 'tmp', file.relative ) );
	} ) ) )
	.pipe( phpFilter )
	.pipe( replace( "'siteorigin-installer-text-domain'", "'" + config.slug + "'" ) )
	.pipe( replace( '{NEXT_VERSION}', version || 'dev' ) )
	.pipe( phpFilter.restore )
	.pipe( gulp.dest( 'tmp' ) );
} );

gulp.task( 'i18n', [ 'copy' ], function () {
	if ( !config.i18n ) {
		return;
	}
	var tmpDir = args.target === 'build:release' ? 'tmp/' : '';
	return gulp.src( config.i18n.src )
	.pipe( sort() )
	.pipe( wpPot( {
		domain: slug,
		package: slug,
		bugReport: 'http://www.siteorigin.com/thread',
		lastTranslator: 'SiteOrigin <support@siteorigin.com>',
		team: 'SiteOrigin <support@siteorigin.com>'
	} ) )
	.pipe( gulp.dest( tmpDir + 'lang/' + slug + '.pot' ) );
} );

gulp.task( 'move', [ 'i18n' ], function () {
	var dest = outDir === 'dist' ? outDir + '/' + slug : outDir;
	return gulp.src( 'tmp/**' )
	.pipe( gulp.dest( dest ) );
} );

gulp.task( 'build:release', [ 'clean', 'move' ], function () {
	del( [ 'tmp' ] );
	var versionNumber = args.hasOwnProperty( 'v' ) ? version : 'dev';
	return gulp.src( outDir + '/**/*' )
	// Set folder permissions to 755 and file permissions to 644.
	.pipe( chmod( {
		owner: {
			read: true,
			write: true,
			execute: false,
		},
		group: {
			read: true,
			write: false,
			execute: false,
		},
		others: {
			read: true,
			write: false,
			execute: false,
		},
	}, {
		owner: {
			read: true,
			write: true,
			execute: true,
		},
		group: {
			read: true,
			write: false,
			execute: true,
		},
		others: {
			read: true,
			write: false,
			execute: true,
		},
	} ) )
	.pipe( gulpif( outDir === 'dist', zip( slug + '.' + versionNumber + '.zip' ) ) )
	.pipe( gulp.dest( outDir ) );
} );

gulp.task( 'build:dev', [ 'clean', 'css', 'browserify' ], function () {
	console.log( 'Watching LESS files...' );
	gulp.watch( config.less.src, [ 'less' ] );

	console.log( 'Watching SCSS files...' );
	gulp.watch( config.sass.src, [ 'sass' ] );

	if ( config.hasOwnProperty( 'babel' ) ) {
		console.log( 'Watching JSX files...' );
		gulp.watch( config.babel.src, [ 'babel' ] );
	}

	if ( typeof config.browserify !== 'undefined' ) {
		console.log( 'Watching Browserify files...' );

		var browserifyWatch = [];
		if ( Array.isArray( config.browserify ) ) {
			for ( i = 0; i < config.browserify.length; i++ ) {
				browserifyWatch.push( config.browserify[ i ].watchFiles );
			}
		}
		else {
			browserifyWatch.push( config.browserify.watchFiles );
		}


		gulp.watch( browserifyWatch, [ 'browserify' ] );
	}
} );

gulp.task( 'default', [ 'build:release' ], function () {

} );


gulp.task( 'updateGoogleFonts', function () {
	if ( ! ( config.googleFonts && config.googleFonts.dest ) ) {
		gutil.log( 'Missing googleFonts.dest config value. Need to know where to write the output file.' );
		return;
	}
	console.log(args);
	if ( ! args.apiKey ) {
		gutil.log( 'Missing apiKey argument. Google Fonts requires an API Key.' );
		return;
	}
	
	var outFile = config.googleFonts.dest;
	
	var fontsUrl = 'https://www.googleapis.com/webfonts/v1/webfonts?sort=alpha&key=' + args.apiKey;
	
	request( {
		url: fontsUrl,
		json: true,
	}, function ( error, response, body ) {
		
		if ( error ) {
			gutil.log( 'An error occurred while fetching fonts:' );
			gutil.log( error.message );
			return;
		}
		
		if ( body.error ) {
			gutil.log( 'An error occurred while fetching fonts:' );
			gutil.log( body.error.code.toString() + ' ' + body.error.message );
			body.error.errors.forEach( function ( error ) {
				gutil.log( error );
			} );
			return;
		}
		
		var fontsString = '<?php\n\nreturn array(\n';
		var fonts = body.items;
		fonts.forEach( function( font ) {
			fontsString += "\t'" + font.family + "' =>";
			fontsString += "\n\t\tarray(\n";

			font.variants.forEach( function ( variant, i ) {
				fontsString += "\t\t\t" + i + " => '" + variant + "',\n"
			} );
			fontsString += "\t\t),\n";
		} );
		fontsString += ");";
		
		fs.writeFile( outFile, fontsString, function ( error ) {
			if ( error ) {
				gutil.log( error.message );
				throw error;
			}
			gutil.log( 'Successfully updated Google Fonts.' );
		} );
	} );
	
} );

gulp.task( 'updateFontAwesome', function () {
	if ( ! ( config.fontAwesome && config.fontAwesome.base ) ) {
		gutil.log( 'Missing fontAwesome.base config value. Need to know where to write the output file.' );
		return;
	}

	request( 'https://github.com/FortAwesome/Font-Awesome/archive/refs/heads/6.x.zip' )
	.pipe( fs.createWriteStream( 'master.zip' ) )
	.on( 'finish', function() {
		gulp.src( 'master.zip' )
		.pipe( unzip() )
		.pipe( gulp.dest( 'tmp' ) )
		.on( 'end', function () {
			del( [ 'master.zip' ] );

			const fontAwesomeTmpDir = 'tmp/Font-Awesome-6.x/';
			const fontAwesome = JSON.parse( fs.readFileSync( fontAwesomeTmpDir + 'metadata/icons.json' ) );

			var fontsString = '<?php\n\nfunction siteorigin_widgets_icons_fontawesome_filter( $icons ){\n\treturn array_merge($icons, array(\n';
			for ( const [ icon, iconProps ] of Object.entries( fontAwesome ) ) {
				fontsString += `\t\t'${icon}' => array( 'unicode' => '&#x${iconProps.unicode};', 'styles' => array( `
				for ( i in iconProps.styles ) {
					fontsString += ( ( i > 0 ) ? ", '" : "'" ) + 'sow-fa' + iconProps.styles[i].charAt(0) + "'";
				}
				fontsString += ' ), ),\n';
			}
			fontsString += '\n\t));\n}\nadd_filter';

			fs.readFile( config.fontAwesome.base + 'filter.php', 'utf8', function( error, data ) {
				if ( error ) {
					console.log( error.message );
					throw error;
				}

				const editedFile = data.replace( /<\?php([\s\S]*?)add_filter/, fontsString );
				fs.writeFile( config.fontAwesome.base + 'filter.php', editedFile, function ( error ) {
					if ( error ) {
						console.log( error.message );
						throw error;
					}
					console.log( 'Successfully updated Font Awesome filter.php. Please manually add migration code for any removed icons. https://fontawesome.com/docs/changelog/' );
				} );
			} );

			fs.readFile( fontAwesomeTmpDir + 'css/regular.css', 'utf8', function( error, data ) {
				if ( error ) {
					console.log( error.message );
					throw error;
				}

				const newVersion = data.match( /Free ([\S]*?) by/ );
				fs.readFile( config.fontAwesome.base + 'style.css', 'utf8', function( error, styleData ) {
					if ( error ) {
						console.log( error.message );
						throw error;
					}
					const oldVersion = styleData.match( /Free ([\S]*?) by/ );
					const newStyle = styleData.replace( oldVersion[1], newVersion[1] );
					fs.writeFile( config.fontAwesome.base + 'style.css', newStyle, function ( error ) {
						if ( error ) {
							console.log( error.message );
							throw error;
						}
						console.log( `Updating Font Awesome ${oldVersion[1]} to ${newVersion[1]}` );
					} );
				} );
			} );

			gulp.src( fontAwesomeTmpDir + 'webfonts/*' )
			.pipe( gulp.dest( config.fontAwesome.base + 'webfonts' ) )
			.on( 'end', function () {
				console.log( 'Successfully moved Font Awesome font files' );
				del( [ 'tmp' ] );
			} );

		} );
	} )
} );
