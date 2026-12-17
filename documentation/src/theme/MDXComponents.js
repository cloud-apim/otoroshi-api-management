// The components of the markdown pages: the theme's, but every table in a box that scrolls on its own,
// so that a wide table never widens the page.
import React from 'react';
import MDXComponents from '@theme-original/MDXComponents';

export default {
  ...MDXComponents,
  table: (props) => (
    <div className="table-scroll">
      <table {...props} />
    </div>
  ),
};
